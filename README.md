# Editor LaTeX

Editor de LaTeX con el PDF al lado, que se actualiza mientras escribes. Todo se ejecuta en tu navegador: no hay servidor, cuentas ni asistente de IA.

## Publicarlo en GitHub Pages

1. Crea un repositorio en GitHub y sube **el contenido** de esta carpeta (con GitHub Desktop: la web de GitHub no admite tantos archivos a la vez).
2. En el repositorio: **Settings → Pages → Deploy from a branch → main → / (root) → Save**.
3. A los pocos minutos se abre en `https://TU-USUARIO.github.io/NOMBRE-DEL-REPOSITORIO/`.

La página es pública, pero tus proyectos no: solo se guardan en tu navegador.

## Usarlo en tu ordenador, sin GitHub

Con Python instalado, abre una terminal en esta carpeta, ejecuta `python -m http.server 8000` y entra en `http://localhost:8000`. Abrir `index.html` con doble clic no funciona.

## Dónde se guardan los proyectos

En el navegador que uses, hasta donde llegue tu disco. Si borras los datos del navegador se pierden: descarga el zip del proyecto de vez en cuando (Proyecto… → Descargar el proyecto en zip).

## Licencias

- Compilador: [TeXlyre BusyTeX](https://github.com/TeXlyre/texlyre-busytex) 1.4.1, AGPL-3.0 (ver `LICENSE`), basado en BusyTeX (MIT) y TeX Live 2026. Se han añadido paquetes y fuentes de TeX Live 2023, cada uno con su propia licencia libre.
- Código de este editor (`index.html`, `app.js`, `engine.js`): AGPL-3.0, como el compilador.
- CodeMirror 5 (MIT), PDF.js (Apache-2.0) y fflate (MIT).
