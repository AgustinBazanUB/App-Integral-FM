import { useCallback, useEffect, useRef, useState } from "react";
import { ecommercePublicEndpoint } from "../services/ecommercePublicEndpoint";

const statusMessages = {
  authorized: "El comprobante está autorizado.",
  pending: "El comprobante sigue pendiente.",
  reconciling: "Estamos verificando el comprobante en ARCA.",
  rejected: "El comprobante requiere revisión en Gestión.",
  error: "El comprobante requiere revisión en Gestión.",
};

export default function PaywayInvoiceAction({ order, accessToken, onUpdate, autoRequest = false }) {
  const pending = useRef(false);
  const automaticOrder = useRef(null);
  const orderId = order.id;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const requestInvoice = useCallback(async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(ecommercePublicEndpoint("order-status"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "invoice", orderId, accessToken }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) {
        throw new Error(data.message || "No se pudo solicitar el comprobante.");
      }
      onUpdate(data.invoice);
    } catch (requestError) {
      setError(requestError.message || "No se pudo consultar ARCA.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, [accessToken, onUpdate, orderId]);

  useEffect(() => {
    if (!autoRequest || order.invoiceRetry || !accessToken || order.paymentStatus !== "approved" || order.invoiceStatus !== "pending"
        || automaticOrder.current === orderId) return;
    automaticOrder.current = orderId;
    requestInvoice();
  }, [accessToken, autoRequest, orderId, order.invoiceRetry, order.invoiceStatus, order.paymentStatus, requestInvoice]);

  return (
    <div className="integration-state">
      <p role="status">{statusMessages[order.invoiceStatus] || "Tu pedido está listo para facturar."}</p>
      {order.documentAvailable && <p>Podés descargar el PDF en Mi pedido.</p>}
      {order.emailStatus === "accepted" && <p>Enviamos la factura al correo de tu compra.</p>}
      {order.emailStatus === "unconfirmed" && <p>El envío por correo sigue sin confirmar. Tu PDF está disponible en Mi pedido.</p>}
      {order.emailStatus === "test" && <p>Comprobante de prueba sin validez fiscal. El correo está desactivado.</p>}
      {!order.documentAvailable && !["rejected", "error"].includes(order.invoiceStatus) && (
        <button type="button" className="button button--secondary" onClick={requestInvoice} disabled={busy || !accessToken}>
          {busy ? "Consultando ARCA…" : order.invoiceStatus === "reconciling" || order.invoiceStatus === "authorized"
            ? "Verificar comprobante"
            : "Solicitar comprobante"}
        </button>
      )}
      {error && <p className="field-error" role="alert">{error}</p>}
    </div>
  );
}
