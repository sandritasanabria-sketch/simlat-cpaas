# API y worker en ECS Fargate: sin servidores que parchar a mano (8.8, 8.19).

resource "aws_cloudwatch_log_group" "api" {
  name              = "/simlat/${var.environment}/api"
  retention_in_days = var.log_retention_days
  kms_key_id        = aws_kms_key.main.arn
}

resource "aws_cloudwatch_log_group" "worker" {
  name              = "/simlat/${var.environment}/worker"
  retention_in_days = var.log_retention_days
  kms_key_id        = aws_kms_key.main.arn
}

resource "aws_ecs_cluster" "main" {
  name = local.name

  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

# Rol de ejecución: descarga la imagen y lee solo los secretos de la aplicación.
data "aws_iam_policy_document" "ecs_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [local.account_id]
    }
  }
}

resource "aws_iam_role" "execution" {
  name               = "${local.name}-ecs-ejecucion"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:${local.partition}:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_iam_policy_document" "execution_secrets" {
  statement {
    actions = ["secretsmanager:GetSecretValue"]
    resources = [
      aws_db_instance.main.master_user_secret[0].secret_arn,
      aws_secretsmanager_secret.admin_token.arn,
      aws_secretsmanager_secret.mq.arn,
      aws_secretsmanager_secret.smpp.arn,
    ]
  }

  statement {
    actions   = ["kms:Decrypt"]
    resources = [aws_kms_key.main.arn]
  }
}

resource "aws_iam_role_policy" "execution_secrets" {
  role   = aws_iam_role.execution.id
  policy = data.aws_iam_policy_document.execution_secrets.json
}

# Rol de la tarea: la aplicación no necesita permisos de AWS por ahora (mínimo privilegio).
resource "aws_iam_role" "task" {
  name               = "${local.name}-ecs-tarea"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

locals {
  image   = "${aws_ecr_repository.app.repository_url}:${var.image_tag}"
  db_json = aws_db_instance.main.master_user_secret[0].secret_arn

  common_environment = [
    { name = "NODE_ENV", value = "production" },
    { name = "DB_HOST", value = aws_db_instance.main.address },
    { name = "DB_PORT", value = tostring(aws_db_instance.main.port) },
    { name = "DB_NAME", value = aws_db_instance.main.db_name },
    { name = "DB_SSL_CA_FILE", value = "/etc/ssl/rds-global-bundle.pem" },
    { name = "RABBITMQ_HOST", value = local.mq_host },
    { name = "SMPP_HOST", value = var.smpp_host },
    { name = "SMPP_PORT", value = tostring(var.smpp_port) },
    { name = "SMPP_PROVIDER_NAME", value = var.smpp_provider_name },
  ]

  common_secrets = [
    { name = "DB_USER", valueFrom = "${local.db_json}:username::" },
    { name = "DB_PASSWORD", valueFrom = "${local.db_json}:password::" },
    { name = "RABBITMQ_USER", valueFrom = "${aws_secretsmanager_secret.mq.arn}:username::" },
    { name = "RABBITMQ_PASSWORD", valueFrom = "${aws_secretsmanager_secret.mq.arn}:password::" },
    { name = "ADMIN_TOKEN", valueFrom = aws_secretsmanager_secret.admin_token.arn },
    { name = "SMPP_SYSTEM_ID", valueFrom = "${aws_secretsmanager_secret.smpp.arn}:system_id::" },
    { name = "SMPP_PASSWORD", valueFrom = "${aws_secretsmanager_secret.smpp.arn}:password::" },
  ]

  # Sistema de archivos de solo lectura; /tmp es un volumen efímero.
  hardening = {
    readonlyRootFilesystem = true
    user                   = "node"
    mountPoints            = [{ sourceVolume = "tmp", containerPath = "/tmp", readOnly = false }]
    linuxParameters        = { initProcessEnabled = true }
  }
}

resource "aws_ecs_task_definition" "api" {
  family                   = "${local.name}-api"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 512
  memory                   = 1024
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }

  volume {
    name = "tmp"
  }

  container_definitions = jsonencode([merge(local.hardening, {
    name         = "api"
    image        = local.image
    essential    = true
    command      = ["node", "dist/api/server.js"]
    portMappings = [{ containerPort = 3000, protocol = "tcp" }]
    environment = concat(local.common_environment, [
      { name = "PORT", value = "3000" },
      { name = "TRUST_PROXY", value = "true" },
    ])
    secrets = local.common_secrets
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.api.name
        awslogs-region        = var.region
        awslogs-stream-prefix = "api"
      }
    }
  })])
}

resource "aws_ecs_task_definition" "worker" {
  family                   = "${local.name}-worker"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }

  volume {
    name = "tmp"
  }

  container_definitions = jsonencode([merge(local.hardening, {
    name        = "worker"
    image       = local.image
    essential   = true
    command     = ["node", "dist/worker/run.js"]
    environment = local.common_environment
    secrets     = local.common_secrets
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.worker.name
        awslogs-region        = var.region
        awslogs-stream-prefix = "worker"
      }
    }
  })])
}

resource "aws_ecs_service" "api" {
  name            = "api"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.api.arn
  desired_count   = var.api_desired_count
  launch_type     = "FARGATE"

  network_configuration {
    subnets          = aws_subnet.app[*].id
    security_groups  = [aws_security_group.app.id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.api.arn
    container_name   = "api"
    container_port   = 3000
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  # El flujo de despliegue de GitHub registra nuevas revisiones con la imagen nueva.
  lifecycle {
    ignore_changes = [task_definition]
  }

  depends_on = [aws_lb_listener.https]
}

resource "aws_ecs_service" "worker" {
  name            = "worker"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.worker.arn
  desired_count   = var.worker_desired_count
  launch_type     = "FARGATE"

  # Una sola sesión SMPP: se detiene la tarea vieja antes de iniciar la nueva.
  deployment_minimum_healthy_percent = 0
  deployment_maximum_percent         = 100

  network_configuration {
    subnets          = aws_subnet.app[*].id
    security_groups  = [aws_security_group.app.id]
    assign_public_ip = false
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  lifecycle {
    ignore_changes = [task_definition]
  }
}
