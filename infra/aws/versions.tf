terraform {
  required_version = ">= 1.6"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }

  # Estado remoto cifrado y con bloqueo. Ver docs/seguridad/AWS-PRODUCCION.md
  # para crear el bucket antes del primer "terraform init".
  # backend "s3" {
  #   bucket       = "simlat-terraform-estado-<cuenta>"
  #   key          = "prod/terraform.tfstate"
  #   region       = "us-east-1"
  #   encrypt      = true
  #   use_lockfile = true
  # }
}

provider "aws" {
  region = var.region

  default_tags {
    tags = local.tags
  }
}

# Región secundaria para la copia de respaldos (continuidad, control 5.30).
provider "aws" {
  alias  = "dr"
  region = var.dr_region

  default_tags {
    tags = local.tags
  }
}
