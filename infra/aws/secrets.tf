# Secretos de la aplicación en Secrets Manager, cifrados con la llave propia (5.17, 8.24).
# Nunca van en variables de Terraform, en el repositorio ni en el chat.

resource "random_password" "admin_token" {
  length  = 48
  special = false
}

resource "aws_secretsmanager_secret" "admin_token" {
  #checkov:skip=CKV2_AWS_57:Rotacion manual trimestral (politica 6.1); la clave de RDS la rota AWS
  name       = "${local.name}/admin-token"
  kms_key_id = aws_kms_key.main.arn
}

resource "aws_secretsmanager_secret_version" "admin_token" {
  secret_id     = aws_secretsmanager_secret.admin_token.id
  secret_string = random_password.admin_token.result
}

resource "aws_secretsmanager_secret" "mq" {
  #checkov:skip=CKV2_AWS_57:Rotacion manual trimestral (politica 6.1); la clave de RDS la rota AWS
  name       = "${local.name}/rabbitmq"
  kms_key_id = aws_kms_key.main.arn
}

resource "aws_secretsmanager_secret_version" "mq" {
  secret_id = aws_secretsmanager_secret.mq.id
  secret_string = jsonencode({
    username = "simlat"
    password = random_password.mq.result
  })
}

# Credencial del agregador SMPP: Terraform crea el secreto con valores de relleno
# y el administrador pone los reales en la consola de AWS. Terraform no los pisa.
resource "aws_secretsmanager_secret" "smpp" {
  #checkov:skip=CKV2_AWS_57:Rotacion manual trimestral (politica 6.1); la clave de RDS la rota AWS
  name       = "${local.name}/smpp"
  kms_key_id = aws_kms_key.main.arn
}

resource "aws_secretsmanager_secret_version" "smpp" {
  secret_id = aws_secretsmanager_secret.smpp.id
  secret_string = jsonencode({
    system_id = "POR-DEFINIR"
    password  = "POR-DEFINIR"
  })

  lifecycle {
    ignore_changes = [secret_string]
  }
}
