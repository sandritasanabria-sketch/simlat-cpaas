output "alb_dns_name" {
  description = "Cree un registro CNAME de domain_name hacia este nombre."
  value       = aws_lb.main.dns_name
}

output "acm_validation_records" {
  description = "Registros CNAME que deben existir en el DNS para validar el certificado."
  value = [for o in aws_acm_certificate.main.domain_validation_options : {
    nombre = o.resource_record_name
    tipo   = o.resource_record_type
    valor  = o.resource_record_value
  }]
}

output "nat_public_ip" {
  description = "IP fija de salida: entréguela al agregador SMPP para su lista blanca."
  value       = aws_eip.nat.public_ip
}

output "ecr_repository_url" {
  value = aws_ecr_repository.app.repository_url
}

output "deploy_role_arn" {
  description = "Guárdelo como variable AWS_DEPLOY_ROLE_ARN del repositorio en GitHub."
  value       = aws_iam_role.deploy.arn
}

output "ecs_cluster" {
  value = aws_ecs_cluster.main.name
}

output "admin_token_secret" {
  description = "Nombre del secreto con el token de administración (léalo en la consola de Secrets Manager)."
  value       = aws_secretsmanager_secret.admin_token.name
}

output "smpp_secret" {
  description = "Ponga aquí la credencial real del agregador SMPP."
  value       = aws_secretsmanager_secret.smpp.name
}
