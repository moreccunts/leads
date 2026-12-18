# Prospectos

Mini CRM personal para seguir prospectos de venta por WhatsApp. Es una PWA hecha con HTML, CSS y JavaScript puros: funciona sin conexión y guarda los datos en el teléfono.

## 1. Subirla a GitHub Pages

1. Creá una cuenta en https://github.com (si no tenés).
2. Arriba a la derecha: **+ → New repository**. Nombre: `prospectos`. Dejalo **Public** y tocá **Create repository**.
3. En el repo nuevo tocá **uploading an existing file**.
4. Arrastrá **todo el contenido** de esta carpeta (`index.html`, `styles.css`, `app.js`, `sw.js`, `manifest.json`, `README.md` y la carpeta `icons`). Tienen que quedar en la raíz del repo, no adentro de otra carpeta.
5. Abajo tocá **Commit changes**.
6. Andá a **Settings → Pages**. En *Source* elegí **Deploy from a branch**, rama **main**, carpeta **/ (root)**, y tocá **Save**.
7. Esperá 1 o 2 minutos. Tu link va a ser `https://TU-USUARIO.github.io/prospectos/`.

## 2. Instalarla en Chrome del Android

1. Abrí el link en **Chrome** del celular.
2. Esperá unos segundos a que cargue del todo. Así queda guardada para usarla sin conexión.
3. Tocá el menú **⋮** (arriba a la derecha) → **Agregar a la pantalla principal** → **Instalar**.
4. Abrila desde el ícono "P" de la pantalla de inicio. Se abre a pantalla completa, sin la barra de Chrome.
5. Para comprobar el modo sin conexión: cerrala, activá el modo avión y volvé a abrirla.

> Los datos quedan **solo en ese teléfono**. Exportá un backup seguido (⚙️ → Exportar backup) y guardalo en Drive o mandátelo a vos mismo por WhatsApp. Si desinstalás la app o borrás los datos de Chrome, se pierden.

## 3. Actualizar la app después de un cambio

1. Hacé el cambio en los archivos.
2. En `sw.js` subí la versión del cache, por ejemplo de `const CACHE_VERSION = 'v1';` a `'v2'`. **Si no la cambiás, el celular va a seguir usando la versión vieja.**
3. Subí los archivos modificados al repo (**Add file → Upload files**, pisando los anteriores) y tocá **Commit changes**.
4. Esperá 1 o 2 minutos y abrí la app en el celular con internet. Va a aparecer el aviso **"Hay una versión nueva de la app"**: tocá **Actualizar**. Si no aparece, cerrá la app del todo y volvé a abrirla.

Tus prospectos no se tocan al actualizar: viven en el almacenamiento del teléfono, no en el cache.

## Probar en la compu

Desde esta carpeta:

```
python -m http.server 8000
```

y abrí `http://localhost:8000` en Chrome. Con las herramientas de desarrollo (F12 → Application) podés ver el service worker, el manifest y los datos guardados.
