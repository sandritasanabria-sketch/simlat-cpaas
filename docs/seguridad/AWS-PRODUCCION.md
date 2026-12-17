# Producción en AWS con controles ISO 27001

Esta guía monta SIMLAT CPaaS en AWS con servicios administrados, pensando en la
auditoría ISO/IEC 27001:2022 y en las exigencias de clientes del sector financiero.
El piloto sigue usando un solo servidor (`docs/DESPLIEGUE.md`); esta arquitectura
es para producción.

## Arquitectura

```
Internet ──► WAF ──► Balanceador (HTTPS, TLS 1.2+) ─┐        subred pública
                                                    ▼
                          ECS Fargate: API (2 tareas, 2 zonas) │ subred de
                          ECS Fargate: worker SMPP (1 tarea) ──┼─► NAT (IP fija) ──► agregador SMPP
                                                    │          │ aplicación
                                                    ▼
                          RDS PostgreSQL multizona · Amazon MQ  │ subred de datos
                          (cifrado KMS, sin salida a internet)  │ (sin internet)

Transversal: KMS · Secrets Manager · CloudTrail (S3 con Object Lock) · GuardDuty ·
Security Hub (CIS y buenas prácticas de AWS) · AWS Config · alarmas por correo · presupuesto
```

Todo está en `infra/aws/` (Terraform). La integración continua valida el código y
lo pasa por el analizador de seguridad checkov: 374 verificaciones aprobadas; las
21 excepciones tienen su justificación escrita junto al recurso.

## Costo mensual aproximado (us-east-1)

Valores aproximados, sin impuestos y sin tráfico de mensajes. Confírmelos con la
[calculadora de AWS](https://calculator.aws/) antes de aprobar el presupuesto.

| Componente | USD/mes aprox. |
|---|---|
| ECS Fargate (2 API + 1 worker) | 45 a 60 |
| RDS PostgreSQL db.t4g.small multizona, 20 GB | 55 a 65 |
| NAT Gateway | 35 a 45 |
| Balanceador de aplicaciones | 20 a 25 |
| Amazon MQ mq.t3.micro | 15 a 20 |
| WAF | 10 a 15 |
| GuardDuty, Security Hub, Config, CloudTrail | 10 a 30 |
| CloudWatch, KMS, Secrets Manager, S3 | 10 a 20 |
| **Total** | **200 a 280** |

Para un clúster de colas multizona (`mq_deployment_mode = "CLUSTER_MULTI_AZ"`)
se necesita `mq.m7g.large` o mayor, lo que suma unos USD 200 al mes.

## Antes de empezar

1. **Pasar la cuenta al plan de pago.** El plan gratuito se cierra cuando se
   acaban los créditos o el plazo, y no sirve para producción.
2. **Proteger la cuenta raíz:** llave física de MFA, sin llaves de acceso, y
   guardarla bajo custodia de la dirección. No se vuelve a usar en el día a día.
3. **Crear usuarios nominales** con IAM Identity Center y MFA obligatorio.
4. **Tener el dominio** (por ejemplo `api.simlat.com.co`) y acceso a su DNS.
5. **Instalar** Terraform 1.6 o superior y la CLI de AWS, y entrar con
   `aws sso login`.

## Pasos

1. Crear el bucket para el estado de Terraform (una sola vez) y descomentar el
   bloque `backend "s3"` de `infra/aws/versions.tf`:

   ```bash
   aws s3api create-bucket --bucket simlat-terraform-estado-<cuenta> --region us-east-1
   aws s3api put-bucket-versioning --bucket simlat-terraform-estado-<cuenta> \
     --versioning-configuration Status=Enabled
   aws s3api put-bucket-encryption --bucket simlat-terraform-estado-<cuenta> \
     --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"aws:kms"}}]}'
   aws s3api put-public-access-block --bucket simlat-terraform-estado-<cuenta> \
     --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
   ```

2. Configurar las variables:

   ```bash
   cd infra/aws
   cp terraform.tfvars.example terraform.tfvars   # dominio, correo de alertas, agregador
   terraform init
   terraform plan -out plan.tfplan
   ```

   Revise el plan con otra persona antes de aplicarlo (gestión de cambios, 8.32).

3. Aplicar: `terraform apply plan.tfplan`. Durante la creación, Terraform espera
   la validación del certificado: en otra terminal ejecute
   `terraform output acm_validation_records` y cree ese registro CNAME en el DNS
   del dominio.
4. Crear en el DNS un CNAME de su dominio hacia `terraform output alb_dns_name`.
5. Aceptar el correo de confirmación de alertas que envía AWS (SNS).
6. Poner la credencial real del agregador en Secrets Manager, en el secreto que
   indica `terraform output smpp_secret`, con el formato
   `{"system_id":"...","password":"..."}`. Entregue al agregador la IP de
   `terraform output nat_public_ip` para su lista blanca.
7. En GitHub, en Settings > Secrets and variables > Actions > Variables, crear
   `AWS_DEPLOY_ROLE_ARN` con el valor de `terraform output deploy_role_arn`.
8. Ejecutar el flujo **Desplegar en AWS** desde la pestaña Actions. Construye la
   imagen, la sube a ECR y actualiza la API y el worker. Hasta este primer
   despliegue las tareas de ECS fallan porque aún no hay imagen; es esperado.
9. Leer el token de administración en Secrets Manager (`terraform output
   admin_token_secret`) y crear la primera cuenta de cliente.

## Lo que queda para el SGSI

- Descargar de **AWS Artifact** los informes ISO 27001 y SOC 2 de AWS y
  guardarlos como evidencia de los controles heredados.
- Revisar **Security Hub** cada mes y registrar las desviaciones.
- Hacer una **prueba de restauración** de RDS cada trimestre y guardar el acta.
- Contratar la **prueba de penetración** antes de recibir clientes financieros.

El mapa completo de controles está en [MAPA-CONTROLES.md](MAPA-CONTROLES.md).
