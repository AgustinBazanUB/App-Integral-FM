# Facturación de Gestión y la tienda

## Antes de cambiar de emisor

Gestión y la tienda usan las mismas Functions fiscales. En producción la configuración debe coincidir con la huella del emisor aprobado en `arca/config.mjs`. Una discrepancia bloquea la emisión en los dos canales. No integrar la rama mientras la configuración productiva corresponda a otro contribuyente.

1. Validar con la constancia de inscripción la razón social, la condición frente al IVA, el domicilio, los datos de Ingresos Brutos y el inicio de actividades. Esta versión cubre ventas internas en pesos de un responsable inscripto habilitado para facturas A comunes y B. Revisar por separado autorizaciones especiales, retenciones, percepciones, exportaciones y otros regímenes que correspondan al negocio.
2. Comprobar ante ARCA la representación del CUIT, el punto de venta de Web Services, WSFEv1 y la consulta al padrón. Verificar el certificado y su clave en el entorno correspondiente. Validar el último número autorizado por tipo y punto de venta antes de emitir. No reutilizar la numeración de otro emisor.
3. Revisar facturas pendientes, conciliaciones y notas de crédito del emisor anterior. Conservar acceso a sus datos fiscales históricos y a los comprobantes originales. Si un comprobante antiguo no tiene los datos impresos guardados y cambia el CUIT, la regeneración del PDF queda bloqueada para evitar mezclar emisores.
4. Verificar los importes y alícuotas por producto y por envío. Validar el remitente de correo. Revisar los permisos de preparación, consulta, autorización y reintentos automáticos por origen. Mantener la lista de orígenes aprobados de Gestión al incorporar `ecommerce`.

## Compra y entrega del comprobante

- Para consumidor final, solicitar identificación desde el límite publicado por ARCA. Admitir identificación voluntaria antes de ese límite. Se admiten DNI, CUIT, CUIL y CDI argentinos. Derivar a atención los documentos extranjeros o situaciones no contempladas.
- Con CUIT fiscal, consultar el padrón y volver a validar la clase al preparar la factura. Si cambia la condición, revisar antes de emitir. Verificar la leyenda de monotributo y la transparencia fiscal cuando correspondan.
- Usar pago confirmado, venta vinculada, una solicitud fiscal por venta, CAE y verificación. El PDF usa la fecha del comprobante. Un error fiscal posterior al cobro no justifica repetir el pago.
- La entrega automática toma el correo del pedido. Ante un resultado SMTP incierto, comprobar el registro de envío antes de reenviar desde Gestión. La descarga privada requiere el acceso del pedido y una factura verificada de la misma venta. En homologación el comprobante se marca sin validez fiscal y no se envía por correo.
- Si la autorización queda pendiente, usar la conciliación o verificación de Gestión. Cuando se confirme la factura web, se intenta la entrega con la misma clave de envío del checkout, incluso con el navegador del cliente cerrado. Las ventas anuladas o en anulación quedan excluidas del envío automático. La mera consulta de estado no emite ni manda correos.

## Revisión antes de publicar

Aplicar [la guía de Firebase de pruebas](FIREBASE-PRUEBAS.md). Verificar en el preview el cliente compilado, Functions, Authentication y Firestore antes de cualquier escritura. En el diagnóstico de preview, `issuerMatches` sólo confirma que coincide el CUIT. `credentialsReady` sólo comprueba el par de claves y vigencia. La autorización para representar al CUIT y usar el punto de venta requiere una verificación en ARCA.

Probar con datos ficticios consumidor final, cliente identificado, exento, monotributista y responsable inscripto. Verificar montos con envío, QR, PDF, reintento de la misma venta y rechazo de acceso cruzado. Conservar los registros en pruebas. Se requiere revisión visual y autorización explícita para integrar.

La pasarela continúa limitada a Payway Sandbox. Para operar en vivo hace falta completar la integración productiva y la habilitación de Payway, incluida la verificación de la respuesta del proveedor. Cambiar las claves por sí solo no habilita cobros.

## Referencias

- ARCA determina [los comprobantes según emisor y receptor](https://www.arca.gob.ar/facturacion/regimen-general/comprobantes.asp) y [los datos exigibles al consumidor final](https://www.arca.gob.ar/fe/emision-autorizacion/datos-comprobantes.asp).
- ARCA detalla [la habilitación de Web Services de factura electrónica](https://www.arca.gob.ar/fe/documentos/AccionesarealizarparaconsumirunWebservicedeFacturaElectr.pdf).
- Payway explica [la adhesión a venta online](https://ayuda.payway.com.ar/cobros/medios-de-pago/venta-online) y publica [el SDK de integración](https://github.com/payway-ar/sdk-node-ventaonline).
