variable "region" {
  description = "Región principal de AWS. us-east-1: EE. UU. es país con nivel adecuado de protección para la SIC."
  type        = string
  default     = "us-east-1"
}

variable "dr_region" {
  description = "Región donde se replican los respaldos de la base de datos."
  type        = string
  default     = "us-west-2"
}

variable "environment" {
  description = "Nombre del entorno (prod, pruebas)."
  type        = string
  default     = "prod"
}

variable "domain_name" {
  description = "Dominio público de la plataforma, por ejemplo api.simlat.com.co."
  type        = string
}

variable "alert_email" {
  description = "Correo que recibe alertas de seguridad, de operación y de presupuesto."
  type        = string
}

variable "monthly_budget_usd" {
  description = "Presupuesto mensual de AWS en dólares. Avisa al 80 % real y al 100 % pronosticado."
  type        = number
  default     = 300
}

variable "github_repository" {
  description = "Repositorio que puede desplegar con OIDC (dueño/nombre)."
  type        = string
  default     = "sandritasanabria-sketch/simlat-cpaas"
}

variable "image_tag" {
  description = "Etiqueta de la imagen en ECR para el primer despliegue. Luego la actualiza el flujo de despliegue."
  type        = string
  default     = "inicial"
}

variable "db_instance_class" {
  type    = string
  default = "db.t4g.small"
}

variable "db_multi_az" {
  description = "Réplica en otra zona de disponibilidad (controles 8.14 y 5.30)."
  type        = bool
  default     = true
}

variable "db_allocated_storage_gb" {
  type    = number
  default = 20
}

variable "enable_cross_region_backups" {
  description = "Replica los respaldos automáticos de RDS a dr_region."
  type        = bool
  default     = true
}

variable "mq_instance_type" {
  description = "Tamaño del broker de Amazon MQ. mq.t3.micro solo admite una instancia; para clúster multizona use mq.m7g.large o superior."
  type        = string
  default     = "mq.t3.micro"
}

variable "mq_deployment_mode" {
  description = "SINGLE_INSTANCE o CLUSTER_MULTI_AZ."
  type        = string
  default     = "SINGLE_INSTANCE"
}

variable "mq_engine_version" {
  type    = string
  default = "3.13"
}

variable "api_desired_count" {
  type    = number
  default = 2
}

variable "worker_desired_count" {
  description = "Normalmente 1: muchos agregadores permiten una sola sesión SMPP por cuenta."
  type        = number
  default     = 1
}

variable "smpp_host" {
  description = "Host del agregador SMPP. La credencial se guarda aparte en Secrets Manager."
  type        = string
  default     = ""
}

variable "smpp_port" {
  type    = number
  default = 2775
}

variable "smpp_provider_name" {
  type    = string
  default = "agregador"
}

variable "log_retention_days" {
  description = "Retención de bitácoras en CloudWatch (control 8.15)."
  type        = number
  default     = 365
}
