# SIMLAT CPaaS: MVP de SMS para Colombia

Plataforma para que empresas envíen SMS por API, con reglas de cumplimiento colombianas, saldo prepago y reportes de entrega. Es la fase 1 del plan: WhatsApp y voz/IVR se agregan después sobre esta misma base.

## Qué hace hoy

- **API REST** con llave por cliente para enviar SMS individuales, masivos (hasta 10.000 por solicitud) o programados.
- **Plantillas** con variables (`Hola {{nombre}}`). Solo se envían plantillas aprobadas por SIMLAT, como pide la Res. CRC 8308 de 2026.
- **Remitentes** por cuenta: código corto o Sender ID alfanumérico, aprobados por SIMLAT.
- **Cumplimiento de la Ley 2300 de 2023**:
  - Marketing y cobranza solo de lunes a viernes de 7:00 a 19:00 y sábados de 8:00 a 15:00, nunca domingos ni festivos (calcula los festivos colombianos de cada año). Fuera de horario el mensaje se reprograma a la siguiente ventana, o se rechaza si el cliente lo pide.
  - Cobranza: máximo un mensaje al día por persona.
  - Transaccionales (OTP, alertas) salen a cualquier hora.
- **Lista de exclusión (opt-out)** por API, y automática cuando el usuario responde SALIR, STOP o BAJA al código corto.
- **Saldo prepago en pesos**: se cobra por segmento al aceptar el mensaje y se devuelve si el operador no lo entrega o si se cancela un programado. Cada movimiento queda en un libro contable.
- **Conector SMPP 3.4** (el estándar de agregadores y operadores) con mensajes largos en partes, GSM-7 o UCS-2 automático, límite de velocidad, reconexión y reportes de entrega (DLR).
- **Webhooks firmados** (HMAC-SHA256) para avisar al cliente cuando un mensaje se entrega o falla.
- **Cola con prioridad** (RabbitMQ): los OTP pasan antes que las campañas.
- **Simulador SMPP** para probar todo sin un proveedor real. Los números que terminan en `0000` simulan un fallo de entrega.
- **Portal web** para clientes: carga de Excel o CSV, campañas con vista previa y costo estimado, seguimiento en vivo, reportes por día, mensajes, plantillas, lista de exclusión, saldo y webhook. Incluye un panel de **administración** para SIMLAT (cuentas, recargas, remitentes y aprobación de plantillas) en `/administracion`.

## Campañas desde Excel

1. El cliente sube un `.xlsx` o `.csv` (con coma o punto y coma) de hasta 100.000 filas. La primera fila son los encabezados.
2. El portal sugiere la columna del celular y asocia las variables de la plantilla con columnas del mismo nombre.
3. La vista previa muestra los primeros mensajes, los números inválidos, los SMS a cobrar y el costo estimado.
4. Al confirmar, la campaña se procesa en segundo plano con las mismas reglas de la API. Las filas rechazadas quedan registradas con su motivo, y si el saldo se acaba la campaña se detiene.
5. Si el servidor se reinicia, la campaña continúa donde quedó, sin duplicar envíos ni cobros.

## Arquitectura

```
Cliente ──► API (Fastify) ──► Reglas + saldo (PostgreSQL) ──► Cola (RabbitMQ) ──► Worker SMS ──► SMPP ──► Agregador/operador
                ▲                                                                   │
                └──────────────── Webhook de estado ◄────── DLR ◄──────────────────┘
```

| Carpeta | Contenido |
| --- | --- |
| `src/api` | Servidor HTTP y rutas `/v1` (clientes) y `/admin` (SIMLAT) |
| `src/services` | Cuentas, plantillas, mensajes, cobro y webhooks |
| `src/compliance` | Horarios de la Ley 2300, opt-out y límite de cobranza |
| `src/lib` | Teléfonos colombianos, codificación SMS, festivos, plantillas |
| `src/worker` | Cliente SMPP y worker de envío |
| `src/simulator` | Simulador de SMSC para desarrollo |
| `migrations` | Esquema de base de datos |

## Ponerlo a funcionar en local

Requisitos: Docker Desktop.

```bash
cp .env.example .env        # cambia ADMIN_TOKEN
docker compose up --build
```

Esto levanta PostgreSQL, RabbitMQ, el simulador SMPP, la API y el portal en `http://localhost:3000`, y el worker.

Para una demostración rápida sin Docker ni RabbitMQ (solo PostgreSQL), todo en un proceso:

```bash
npm install && npm run build:web
DATABASE_URL=postgres://... ADMIN_TOKEN=demo npm run dev:all
# Portal: http://localhost:3000 · Administración: http://localhost:3000/administracion
```

Sin Docker (Node 22, PostgreSQL y RabbitMQ instalados):

```bash
npm install
export DATABASE_URL=postgres://... RABBITMQ_URL=amqp://localhost ADMIN_TOKEN=... SMPP_HOST=localhost
npm run dev:simulator   # terminal 1
npm run dev:api         # terminal 2
npm run dev:worker      # terminal 3
```

## Ejemplo de uso

```bash
ADMIN=cambia-este-token
API=http://localhost:3000

# 1. SIMLAT crea la cuenta del cliente (devuelve la llave de API una sola vez)
curl -s -X POST $API/admin/accounts -H "x-admin-token: $ADMIN" -H 'content-type: application/json' \
  -d '{"name":"Banco Ejemplo SAS","nit":"900123456-7","smsPriceCop":30}'

# 2. Recarga saldo y asigna el código corto
curl -s -X POST $API/admin/accounts/<ID>/topup   -H "x-admin-token: $ADMIN" -H 'content-type: application/json' -d '{"amountCop":100000}'
curl -s -X POST $API/admin/accounts/<ID>/senders -H "x-admin-token: $ADMIN" -H 'content-type: application/json' -d '{"value":"89123","type":"short_code"}'

# 3. El cliente crea una plantilla y SIMLAT la aprueba
curl -s -X POST $API/v1/templates -H "authorization: Bearer <LLAVE>" -H 'content-type: application/json' \
  -d '{"name":"otp","category":"transactional","body":"Tu codigo es {{codigo}}. No lo compartas."}'
curl -s -X POST $API/admin/templates/<TEMPLATE_ID>/approve -H "x-admin-token: $ADMIN"

# 4. Enviar
curl -s -X POST $API/v1/sms -H "authorization: Bearer <LLAVE>" -H 'content-type: application/json' \
  -d '{"to":"3001234567","templateId":"<TEMPLATE_ID>","variables":{"codigo":"482913"},"sender":"89123","clientRef":"pedido-77"}'

# 5. Consultar estado
curl -s $API/v1/sms/<MESSAGE_ID> -H "authorization: Bearer <LLAVE>"
```

### Rutas principales

| Método y ruta | Para qué |
| --- | --- |
| `POST /v1/sms` | Enviar un SMS (`scheduleAt`, `outsideHours: defer\|reject`, `transliterate`) |
| `POST /v1/sms/bulk` | Envío masivo con resultado por destinatario |
| `POST /v1/sms/preview` | Ver codificación, segmentos y precio de un texto |
| `GET /v1/sms`, `GET /v1/sms/:id` | Consultar mensajes (filtros: estado, número, clientRef) |
| `GET /v1/sms/stats?from=&to=` | Resumen por estado y costo |
| `DELETE /v1/sms/:id` | Cancelar un programado (devuelve el saldo) |
| `GET/POST /v1/templates` | Plantillas del cliente |
| `GET /v1/senders` | Remitentes aprobados |
| `GET/POST/DELETE /v1/opt-outs` | Lista de exclusión |
| `GET /v1/account`, `GET /v1/account/ledger` | Saldo y movimientos |
| `POST /v1/campaigns/uploads` | Subir Excel/CSV (multipart, campo `file`) |
| `POST /v1/campaigns/preview`, `POST /v1/campaigns` | Revisar y lanzar una campaña |
| `GET /v1/campaigns/:id`, `/errors`, `/export.csv`, `POST /stop` | Seguimiento de la campaña |
| `GET /v1/reports/daily`, `GET /v1/reports/messages.csv` | Reporte por día y exportación |
| `PUT /v1/account/webhook` | URL del webhook; devuelve el secreto de firma |
| `/admin/...` | Alta de cuentas, recargas, remitentes, aprobación de plantillas, suspensión |

### Verificar la firma del webhook

```js
const expected = crypto.createHmac('sha256', SECRETO).update(cuerpoCrudo).digest('hex');
const valido = expected === req.headers['x-simlat-signature'];
```

## Pruebas

```bash
npm test   # unitarias + integración (la integración necesita TEST_DATABASE_URL con PostgreSQL)
```

La prueba de integración levanta el simulador SMPP y recorre el flujo completo: envío, DLR, cobro, devolución, webhooks, mensajes largos, horarios, opt-out por SMS, límite de cobranza, envío masivo y falta de saldo.

## Pasar a un proveedor real

1. Pedir al agregador credenciales SMPP (host, puerto, system_id, contraseña) y el código corto asignado.
2. Cambiar `SMPP_HOST`, `SMPP_PORT`, `SMPP_SYSTEM_ID`, `SMPP_PASSWORD`, `SMPP_PROVIDER_NAME` y `SMPP_TPS` en el `.env` del servidor.
3. Registrar ese código corto como remitente de cada cuenta.

## Producción en AWS e ISO 27001

La infraestructura de producción está en `infra/aws/` (Terraform): red en tres capas, ECS Fargate, RDS PostgreSQL multizona, Amazon MQ, WAF, KMS, Secrets Manager, CloudTrail inalterable, GuardDuty, Security Hub y alertas. Guía paso a paso en [docs/seguridad/AWS-PRODUCCION.md](docs/seguridad/AWS-PRODUCCION.md) y relación con los controles del Anexo A en [docs/seguridad/MAPA-CONTROLES.md](docs/seguridad/MAPA-CONTROLES.md).

La aplicación acepta, además de `DATABASE_URL` y `RABBITMQ_URL`, las piezas por separado (`DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_SSL_CA_FILE`, `RABBITMQ_HOST`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD`), que es como ECS las inyecta desde Secrets Manager.

## Pendiente para próximas versiones

- Usuarios con correo y contraseña en el portal (hoy se ingresa con la llave de API).
- Varios proveedores SMPP con enrutamiento por costo y respaldo.
- Integración con el validador centralizado de la CRC cuando entre en operación.
- Límite de velocidad compartido en Redis y bloqueo de campañas para correr varias copias de la API (hoy: una sola copia).
- Webhooks con cola de reintentos persistente.
- Fases 2 y 3: WhatsApp e IVR.
