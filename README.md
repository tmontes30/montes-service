# Montes Service

App web para llevar las mantenciones de bicicleta del taller: clientes, servicios, fecha de entrega, entregadas y pagos.

**En línea:** https://cavedevz.com/montes-service/

- Sitio estático (HTML/CSS/JS), publicado con GitHub Pages.
- Datos en Firebase Firestore (proyecto `montes-service-tm`), con login de Google.
  Solo la cuenta del dueño puede leer o escribir (ver `firestore.rules`).
- Funciona sin señal: los cambios se guardan en el celular y se sincronizan al volver la conexión.

## Desarrollo

```sh
python -m http.server 8000   # luego abrir http://localhost:8000
firebase deploy --only firestore:rules   # si cambias las reglas
```
