# RabbitMQ administrado (Amazon MQ). Solo acepta AMQPS (TLS) en el puerto 5671.
resource "random_password" "mq" {
  length  = 32
  special = false
}

resource "aws_mq_broker" "main" {
  #checkov:skip=CKV_AWS_209:Amazon MQ para RabbitMQ solo cifra con llave de AWS; no admite llave propia
  broker_name                = local.name
  engine_type                = "RabbitMQ"
  engine_version             = var.mq_engine_version
  host_instance_type         = var.mq_instance_type
  deployment_mode            = var.mq_deployment_mode
  publicly_accessible        = false
  auto_minor_version_upgrade = true
  apply_immediately          = false

  subnet_ids      = var.mq_deployment_mode == "SINGLE_INSTANCE" ? [aws_subnet.data[0].id] : aws_subnet.data[*].id
  security_groups = [aws_security_group.data.id]

  user {
    username = "simlat"
    password = random_password.mq.result
  }

  logs {
    general = true
  }

  maintenance_window_start_time {
    day_of_week = "SUNDAY"
    time_of_day = "09:00"
    time_zone   = "UTC"
  }
}

locals {
  mq_host = regex("amqps://([^:/]+)", aws_mq_broker.main.instances[0].endpoints[0])[0]
}
