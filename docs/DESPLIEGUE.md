# Despliegue del piloto en un solo servidor

Todo corre en un servidor Linux con Docker: base de datos, cola, API con el portal, worker de SMS, HTTPS automático y una copia de seguridad diaria de la base de datos. Sirve igual para AWS EC2, Database Mart o cualquier VPS con Ubuntu.

**Tamaño recomendado:** 2 CPU y 2 GB de RAM o más, 30 GB de disco, Ubuntu 24.04.

## 1. Crear el servidor

### Opción A: AWS EC2 (usa los créditos del plan gratuito)

1. En la consola de AWS, abre **EC2** y luego **Launch instance**.
2. Nombre: `simlat-piloto`. Imagen: **Ubuntu Server 24.04 LTS**.
3. Tipo de instancia: **t3.small** (2 GB). Está marcado como apto para el plan gratuito.
4. Par de llaves: crea uno nuevo y guarda el archivo `.pem` en tu computador. No lo compartas.
5. Red, grupo de seguridad: permite **SSH (22) solo desde Mi IP**, **HTTP (80)** y **HTTPS (443)** desde cualquier lugar.
6. Almacenamiento: **30 GB gp3**.
7. Lanza la instancia. Luego, en **Elastic IPs**, asigna una IP fija y asóciala a la instancia.

Importante: el plan gratuito cierra la cuenta cuando se acaban los créditos o a los 6 meses. Antes de eso, pasa la cuenta a plan de pago para no perder el servidor.

### Opción B: Database Mart u otro VPS

Contrata un VPS Linux con Ubuntu 24.04 y al menos 4 GB de RAM. Anota la IP pública y la contraseña o llave de acceso que te envíen.

## 2. Apuntar el dominio

En el proveedor de tu dominio, crea un registro **A** (por ejemplo `sms.simlat.co`) con la IP pública del servidor. Puede tardar unos minutos en propagarse. Caddy necesita esto para emitir el certificado HTTPS.

## 3. Dar acceso de solo lectura al repositorio

El repositorio es privado. En el servidor:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/simlat_deploy -N ""
cat ~/.ssh/simlat_deploy.pub
```

Copia esa línea en GitHub: repositorio **simlat-cpaas** > **Settings** > **Deploy keys** > **Add deploy key** (sin permiso de escritura). Luego:

```bash
printf 'Host github.com\n  IdentityFile ~/.ssh/simlat_deploy\n' >> ~/.ssh/config
sudo mkdir -p /opt/simlat-cpaas && sudo chown "$USER" /opt/simlat-cpaas
git clone git@github.com:sandritasanabria-sketch/simlat-cpaas.git /opt/simlat-cpaas
```

## 4. Instalar

```bash
cd /opt/simlat-cpaas
sudo DOMAIN=sms.simlat.co bash deploy/install.sh
```

El script instala Docker, crea memoria de intercambio, genera `deploy/.env` con claves aleatorias y arranca todo con el **simulador SMPP** (no envía a celulares reales). Al final muestra el token de administración: guárdalo en un gestor de contraseñas.

Abre `https://sms.simlat.co/administracion`, crea la primera cuenta de cliente y usa su llave en `https://sms.simlat.co`.

## 5. Conectar el proveedor SMS real

Cuando tengas las credenciales SMPP del agregador, edita `deploy/.env` en el servidor:

```
SMPP_HOST=host-del-agregador
SMPP_PORT=2775
SMPP_SYSTEM_ID=...
SMPP_PASSWORD=...
SMPP_PROVIDER_NAME=nombre-del-agregador
SMPP_TPS=50
```

Y reinicia sin el simulador:

```bash
cd /opt/simlat-cpaas/deploy
docker compose -f docker-compose.prod.yml --profile simulador down simulator
docker compose -f docker-compose.prod.yml up -d
```

Si el agregador exige IP fija autorizada, dale la IP elástica del servidor.

## Operación diaria

| Tarea | Comando (en `/opt/simlat-cpaas/deploy`) |
| --- | --- |
| Ver estado | `docker compose -f docker-compose.prod.yml ps` |
| Ver registros | `docker compose -f docker-compose.prod.yml logs -f api worker` |
| Actualizar a la última versión | `git pull && docker compose -f docker-compose.prod.yml up -d --build` |
| Copias de seguridad | Carpeta `deploy/backups/` (una diaria, se guardan 14) |
| Restaurar una copia | `gunzip -c backups/ARCHIVO.sql.gz \| docker compose -f docker-compose.prod.yml exec -T postgres psql -U simlat simlat` |

Las copias quedan en el mismo servidor. Para el piloto conviene descargarlas de vez en cuando (`scp`) o, en AWS, copiarlas a S3.
