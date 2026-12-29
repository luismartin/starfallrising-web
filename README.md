# starfallrising.com

Web pública de **Starfall Rising**: la página del juego, la política de privacidad
(`/privacidad/`) y `app-ads.txt` en la raíz del dominio.

Se publica con GitHub Pages desde la rama `main` (raíz), con el dominio
`starfallrising.com` (`CNAME`). Los DNS están en Cloudflare en modo «DNS only»
(nube gris): las IP del proxy de Cloudflare se bloquean en España durante los partidos.

**La fuente es `site/` del repo del juego** (`luismartin/stellar_assault`, privado), donde
los tests comprueban que la política coincide con `docs/privacidad.md`. Tras cambiar
`site/` allí, se copia aquí tal cual (`tool/sync_site.sh` del juego). No se edita a mano.

## Formulario de comentarios (`/feedback/`)

La página viene de `site/`, como el resto. Lo que envía lo recibe una función de Netlify
(`netlify/functions/feedback.mjs`, proyecto `starfallrising-feedback`), que lo manda por
email con Resend. Esto sí se edita aquí: `netlify/`, `netlify.toml`, `package.json`, `package-lock.json`,
`.gitignore` y `test/`.

Variables del proyecto de Netlify, nunca en este repo (es público): `RESEND_API_KEY`,
`FEEDBACK_TO` y `FEEDBACK_FROM`. `npm test` comprueba que la página y la función encajan.

### Spam

- Se descarta en silencio lo que solo hace un bot (campo trampa, menos de 2 s) y se rechazan
  los envíos que no vienen de `https://starfallrising.com` y los que pasan de 10 por hora e IP.
- Lo dudoso **se entrega etiquetado**, con «[Posible spam]» en el asunto: un teléfono
  internacional junto a una app de mensajería o, con el captcha encendido, sin verificar.
- El **captcha** (Cloudflare Turnstile) está hecho y apagado. Orden para encenderlo: la
  política de privacidad ya lo nombra; la clave pública en `TURNSTILE_SITE_KEY` de la página
  (en `site/` del juego), publicada; y al final la secreta en Netlify, como
  `TURNSTILE_SECRET_KEY`, y desplegar. Al revés, todo llegaría etiquetado.
- Que Cloudflare no responda nunca bloquea un mensaje.

La función no se despliega sola al fusionar: hay que lanzarlo en Netlify.
