data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}
data "aws_region" "current" {}

data "aws_availability_zones" "available" {
  #checkov:skip=CKV_AWS_394:Se toman siempre las dos primeras zonas con slice
  state = "available"
}

locals {
  name       = "simlat-${var.environment}"
  account_id = data.aws_caller_identity.current.account_id
  partition  = data.aws_partition.current.partition
  region     = data.aws_region.current.region
  azs        = slice(data.aws_availability_zones.available.names, 0, 2)

  tags = {
    Proyecto      = "simlat-cpaas"
    Entorno       = var.environment
    GestionadoPor = "terraform"
    Clasificacion = "confidencial"
  }
}
