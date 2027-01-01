# Homologación y checkout móvil · 1 de enero de 2027

Rama `codex/qa-homologacion-checkout-0101` desde `origin/main` 056e847132e9167cfc971b6a19a0bb978d7c1e51, avanzada hasta [#75](https://github.com/AgustinBazanUB/App-Integral-FM/pull/75) 660dd3f8bb7d6b534793f62a9119ce58a744db81. Sin #76. Cambios fiscales en ec3769e y de tienda en eb9d2a1. Revisión sin integración a main.

## Qué se comprobó fuera del emulador

- Netlify informó éxito para el SHA de #75. En tienda y Gestión se comprobó el mismo recurso `index-BNc6zewI.js` con el proyecto, app, dominio de Auth y bucket de pruebas. [La consulta pública](https://deploy-preview-75--appintegralflormia.netlify.app/.netlify/functions/preview-firebase-status) devolvió HTTP 200. Proyecto, credencial efectiva, Authentication y lectura de Firestore verificados para `app-integral-fm-pruebas`. Sin escrituras en el preview.
- En #75 coinciden la identidad y razón social revisadas, están presentes los campos de impresión y el entorno es homologación. Credenciales sin validar en el servidor, punto de venta sin configurar y CAE desactivado. Son variables de esa rama. No asumir que las hereda otro preview. No se accedió al panel autenticado de administrador del preview.
- Se contrastó el identificador público de la sociedad con la comprobación de identidad del servidor antes de transmitirlo a homologación. Dos lanzadores locales de pruebas conservan el emisor anterior. Se dejaron intactos. El par local de homologación es válido, la clave coincide y el certificado vence el 27/09/2028. El alias del certificado y la fecha coinciden con WSASS.
- En [WSASS → Autorizaciones](https://www.arca.gob.ar/ws/WSASS/html/verautorizaciones.html), las filas de ambos servicios del alias local tenían al dador como representado. Ninguna de las cinco filas visibles correspondía al emisor de #75. No se modificaron permisos.
- La validación externa se hizo desde el proceso local aislado, con tickets WSAA independientes. Se comprobó que el token y la firma de cada solicitud correspondieran a su ticket vigente y que el emisor fuera el revisado. No se usó caché compartida, Firebase ni operaciones de CAE.

| Servicio | WSAA | Solicitud y resultado |
| --- | --- | --- |
| WSFEv1, `wsfe` | Autenticó | `FEParamGetPtosVenta` con la sociedad en Auth.Cuit. HTTP 500, `arca-soap-http-error`, sin falla SOAP interpretable. Sin PV confirmado. Una consulta de disponibilidad FEDummy aparte terminó en `arca-timeout`. |
| Constancia de inscripción, `ws_sr_constancia_inscripcion` | Autenticó | `personaServiceA5/getPersona_v2` con la sociedad en cuitRepresentada e idPersona. HTTP 500, `soap:Server` con referencia a representación. No se pudo comprobar el estado del emisor. |
| CAE y Payway Sandbox externos | Bloqueados | No se intentaron autorizaciones, compras, envíos ni comunicaciones. El antecedente de #67 correspondía a otra configuración. No se tomó su punto de venta. |

El 600 observado en #75 no se reprodujo. La ausencia de la representación en WSASS es un bloqueo comprobado. No se determinó la causa única del 600. El diagnóstico actualizado distingue disponibilidad del padrón de una consulta autenticada del emisor y no clasifica errores de WSFE como punto inexistente.

## Pruebas locales reproducibles

En PowerShell, con emuladores exclusivos y el proyecto de pruebas. Ejecutar los escenarios de pedidos y el de navegación en **instancias Firestore distintas**. Cada ejecución de pedidos genera un producto nuevo. Los importes son ficticios.

```powershell
$env:FIRESTORE_EMULATOR_HOST = '127.0.0.1:8186'
node scripts/qa-web-fulfillment.mjs
node scripts/qa-web-fulfillment.mjs --consumer-caba
# En otra consola con Auth 9186 y Firestore local independiente en 8286
$env:QA_FIRESTORE_PORT = '8286'
npm run dev:ecommerce:qa
```

| Por ejecución | Unidades | Flete | Total | Resultado |
| --- | ---: | ---: | ---: | --- |
| Retiro | 2 | $0 | $2.000 | B, código incorrecto denegado y retiro completado |
| CABA, CP 1000 | 2 | $500 | $2.500 | A en el caso principal y B consumidor final en la variante. Respuesta fiscal perdida y recuperada por consulta |
| La Plata, Buenos Aires, CP 1900 | 2 | $850 | $2.850 | B, pago con demora conciliado sin segundo cargo |
| Total por ejecución | 6 | $1.350 | $7.350 | Tres ventas, tres movimientos, tres entregas y tres facturas simuladas |

- Cada rechazo y cancelación libera la reserva sin venta. La protección fiscal impide llegar a la pasarela sin configuración. Solo en el doble de prueba se inyectan las respuestas. Se verifican un cargo por aprobación, una autorización y una verificación por orden pese a reintentos, reserva liberada al cierre, físico local 20 → 18 → 16 → 14 y depósito 50 → 50.
- Cada comprobante verifica receptor, emisor ficticio, clase, importe y leyenda de homologación. El controlador privado devuelve PDF con HTTP 200 y `no-store` y rechaza otro acceso con 403. La suite incluye la protección histórica al reimprimir. Tres filas de prueba únicas aun con entrada duplicada y cero ingresos comerciales.
- Desde `/tienda` y carrito local de dos unidades se comprobó persistencia al recargar. En Chrome, 360×800 y 390×844, el ancho del documento coincidió con el viewport, los controles comprobados tenían etiqueta y el selector permitió usar flechas y Enter. Buscar `Calle QA 123`. Se comprobaron CABA y La Plata. Tigre sin tarifa e ingreso sin altura impidieron avanzar. El cálculo también validó envío gratis por promoción sintética sin alterar las tarifas.
- Antes de la corrección, al cambiar de La Plata a retiro el formulario indicaba sin cargo y total de $2.850. Después, PBA → retiro en 360 px y CABA → retiro en 390 px dejaron $2.000. Se usa el mismo total para el umbral de identificación. No se operó una tarjeta.

## Validación y próximos pasos

- `node --test tests/arca*.test.mjs tests/ecommerce*.test.mjs tests/metrics*.test.mjs tests/shipping*.test.mjs` pasó 345 pruebas, incluidas las de Payway.
- `npm test` pasó 1.183. `npm run test:rules` pasó 160 en el emulador de demostración. El puerto local 8080 estaba ocupado y las siete pruebas de envíos necesitaban la variable adicional. La corrida final usó `FIRESTORE_EMULATOR_HOST=127.0.0.1:8386` y `FM_TEST_FIRESTORE_PORT=8386`.
- `npm run build:surfaces` compiló Gestión y tienda con advertencias de tamaño de archivos. `git diff --check` pasó.

1. **Actualización posterior del PR #77 (01/01):** WSASS confirmó ambas relaciones de homologación, `wsfe` y `ws_sr_constancia_inscripcion`, para la sociedad y el alias revisados. Se conservaron las relaciones existentes. Después, WSAA emitió ambos tickets; FEParamGetPtosVenta agotó el plazo y padrón devolvió HTTP 500 / `soap:Server`. La repetición en otro proceso recibió `coe.alreadyAuthenticated`. No repetir las altas ni inferir causa del código 600. [Ver actualización del PR](https://github.com/AgustinBazanUB/App-Integral-FM/pull/77).
2. Con el emisor revisado en `ARCA_ISSUER_CUIT` y rutas privadas en `QA_CERT_FILE` y `QA_KEY_FILE`, ejecutar `node scripts/qa-arca-readonly.mjs` en un proceso nuevo. Si WSAA informa un ticket ya activo, esperar su vencimiento; no abrir procesos repetidos. La salida JSON del diagnóstico registra `checkedAt` y `ticketExpiresAt` (UTC) cuando se obtiene un ticket, incluso si falla la consulta posterior. No registra el token ni la firma. Si no se obtuvo un ticket, no inventar su hora de expiración y consultar la evidencia autorizada anterior. Confirmar padrón activo y PV habilitado para Web Services. Si persiste un fallo, conservar hora, servicio y código sin credenciales.
3. El responsable del entorno debe verificar configuración de la rama, aislamiento y credenciales de homologación, secuencias A/B y Payway Sandbox antes de una prueba externa autorizada. Confirmar CAE por consulta, PDF privado, reintentos, rechazo, demora, reserva, entrega y métricas.
4. Al 7/1 son viables las pruebas internas locales con dobles. No habilitar ventas públicas con esta evidencia. Requieren además emisor y punto de venta productivos verificados, credenciales y controles de cobro, entrega fiscal, tarifas comerciales, revisión visual y autorización explícita de integración. Nunca trasladar datos de prueba.
