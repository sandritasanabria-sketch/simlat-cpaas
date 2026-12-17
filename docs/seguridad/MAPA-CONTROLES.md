# Mapa de controles técnicos ISO/IEC 27001:2022

Relación entre los controles del Anexo A y dónde se implementan en este
repositorio. La Declaración de Aplicabilidad completa (93 controles) está en el
documento del SGSI de SIMLAT. Estado: **Hecho** (en el código), **Infra** (en
`infra/aws`, activo al aplicar Terraform), **Pendiente** (por desarrollar).

| Control | Qué exige | Dónde está | Estado |
|---|---|---|---|
| 5.14 Transferencia de información | Cifrado en tránsito | Balanceador con `ELBSecurityPolicy-TLS13-1-2-2021-06` (`alb.tf`); TLS obligatorio en RDS (`rds.force_ssl`, `rds.tf`) y verificación del certificado (`src/db.ts`, `DB_SSL_CA_FILE`); AMQPS hacia Amazon MQ (`src/config.ts`); webhooks firmados con HMAC (`src/lib/crypto.ts`) | Hecho e Infra |
| 5.15 Control de acceso | Acceso por cuenta y mínimo privilegio | Llaves de API por cuenta y aislamiento de datos por `account_id` (`src/api/app.ts`, `src/services/*`); roles IAM separados (`ecs.tf`) | Hecho e Infra |
| 5.17 Información de autenticación | Secretos protegidos | Llaves de API guardadas como hash SHA-256 (`src/lib/crypto.ts`); secretos en Secrets Manager con KMS (`secrets.tf`); contraseña de RDS administrada por AWS (`rds.tf`) | Hecho e Infra |
| 5.23 Servicios en la nube | Configuración segura | Security Hub con CIS 3.0 y buenas prácticas de AWS, AWS Config (`audit.tf`) | Infra |
| 5.28 Recolección de evidencia | Bitácoras inalterables | CloudTrail con validación de integridad en S3 con Object Lock en modo COMPLIANCE por 365 días (`audit.tf`) | Infra |
| 5.30 Continuidad TIC | Recuperación ante fallas | RDS multizona, respaldos de 35 días y réplica de respaldos en otra región (`rds.tf`); API en dos zonas (`ecs.tf`) | Infra |
| 5.31 Requisitos legales | Ley 2300 y CRC | Reglas de horario, festivos y cobranza (`src/compliance/rules.ts`); plantillas (`src/lib/templates.ts`) | Hecho |
| 5.34 Datos personales | Habeas Data | Lista de exclusión (opt-out) y región us-east-1 (`variables.tf`) | Hecho e Infra |
| 8.2 Acceso privilegiado | Sin llaves permanentes | Despliegue con OIDC limitado a la rama `main` (`github-oidc.tf`, `.github/workflows/deploy-aws.yml`); política de contraseñas de IAM (`audit.tf`) | Infra |
| 8.3 Restricción de acceso | Separación entre clientes | Consultas filtradas por cuenta en todos los servicios (`src/services/*`) | Hecho |
| 8.4 Acceso al código fuente | Repositorio controlado | Repositorio privado; falta activar la protección de la rama `main` | Pendiente |
| 8.5 Autenticación segura | MFA | Usuarios del portal con contraseña y MFA | Pendiente |
| 8.6 Gestión de capacidad | Alertas | Alarmas de CPU y espacio de RDS, instancias sanas y errores 5xx (`alerts.tf`); límite de tasa en la API (`src/api/app.ts`) | Hecho e Infra |
| 8.7 Protección contra malware | Detección | GuardDuty (`audit.tf`); análisis de imágenes en ECR (`ecr.tf`) | Infra |
| 8.8 Vulnerabilidades técnicas | Análisis y parches | Escaneo de imágenes al subirlas (`ecr.tf`); parches menores automáticos en RDS y Amazon MQ; checkov en CI | Infra |
| 8.9 Gestión de la configuración | Configuración como código | Toda la infraestructura en Terraform, validada en CI (`.github/workflows/ci.yml`) | Hecho |
| 8.12 Prevención de fuga de datos | Bitácoras sin secretos | El WAF oculta `authorization`, `cookie` y `x-admin-token` en sus registros (`alb.tf`) | Infra |
| 8.13 Respaldo | Copias y retención | Respaldos automáticos de RDS de 35 días; instantánea final al borrar; protección contra borrado (`rds.tf`) | Infra |
| 8.14 Redundancia | Alta disponibilidad | RDS multizona; dos tareas de API en dos zonas (`rds.tf`, `ecs.tf`) | Infra |
| 8.15 Registro de eventos | Bitácoras centralizadas | CloudTrail, VPC Flow Logs, bitácoras de la aplicación, del WAF y del balanceador, retención de 365 días con KMS | Infra |
| 8.16 Monitoreo | Alertas de seguridad | Alarmas CIS (uso de la cuenta raíz, ingreso sin MFA, cambios en IAM, CloudTrail, KMS y grupos de seguridad) y hallazgos altos de GuardDuty por correo (`alerts.tf`) | Infra |
| 8.17 Sincronización de relojes | Hora común | Amazon Time Sync en los servicios administrados | Infra |
| 8.19 Instalación de software | Imágenes inmutables | Etiquetas inmutables en ECR; contenedores con sistema de archivos de solo lectura y usuario sin privilegios (`ecr.tf`, `ecs.tf`, `Dockerfile`) | Hecho e Infra |
| 8.20 a 8.22 Redes | Segmentación | VPC con subredes pública, de aplicación y de datos; la de datos sin internet; grupo de seguridad por defecto bloqueado (`network.tf`) | Infra |
| 8.23 Filtrado web | WAF | Reglas administradas de AWS y límite por IP (`alb.tf`) | Infra |
| 8.24 Criptografía | Cifrado en reposo | Llave KMS propia con rotación anual para RDS, secretos, bitácoras, ECR y SNS (`kms.tf`) | Infra |
| 8.25 a 8.29 Desarrollo seguro | Validación y pruebas | Validación de entradas con zod, consultas parametrizadas, TypeScript estricto, pruebas automáticas en CI | Hecho |
| 8.31 Separación de entornos | Pruebas sin datos reales | Simulador SMPP y base de pruebas; variable `environment` para cuentas separadas | Hecho |
| 8.32 Gestión de cambios | Cambios revisados | Pull requests con CI; despliegue manual solo desde `main` (`deploy-aws.yml`); migraciones con candado para que dos instancias no choquen (`src/migrate.ts`) | Hecho |

## Pendientes técnicos para la certificación

1. Usuarios del portal con correo, contraseña (argon2id) y MFA, en lugar de entrar con la llave de API (8.5).
2. Bitácora de auditoría dentro de la aplicación: quién creó cuentas, cambió saldos o exportó datos (8.15).
3. Retención configurable y borrado automático del contenido de los mensajes (8.10).
4. Enmascarar números de teléfono en bitácoras y en las vistas de soporte (8.11).
5. Activar en GitHub la protección de `main` con revisión obligatoria, Dependabot y escaneo de secretos (8.4, 8.8).
6. Rotación trimestral del token de administración y de la credencial SMPP (5.17).
