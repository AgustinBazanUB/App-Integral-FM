import { useEffect, useMemo, useState } from "react";
import { Badge, Button, FormField, Modal, Skeleton, Toast } from "../../design-system";
import { listAllCustomersForExport } from "./crmService";
import {
  CUSTOMER_EXPORT_DATE_PRESETS,
  CUSTOMER_EXPORT_FORMATS,
  CUSTOMER_EXPORT_ZONE_ALL,
  CUSTOMER_EXPORT_ZONE_NONE,
  buildCustomerExportFilename,
  buildCustomersExportCsv,
  buildCustomersExportJson,
  collectExportZoneOptions,
  filterCustomersForExport,
} from "./customerExport";

const defaultFilters = {
  zone: CUSTOMER_EXPORT_ZONE_ALL,
  datePreset: "all",
  fromDate: "",
  toDate: "",
  onlyWhatsappReady: true,
  format: "csv",
};

function triggerBrowserDownload(content, fileName, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function CustomerExportModal({ open, onClose, profile, zones = [], onExported }) {
  const [filters, setFilters] = useState(defaultFilters);
  const [customers, setCustomers] = useState([]);
  const [status, setStatus] = useState("idle");
  const [loadError, setLoadError] = useState("");
  const [lastDownload, setLastDownload] = useState("");
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    setStatus("loading");
    setLoadError("");
    listAllCustomersForExport(profile)
      .then((items) => {
        if (!active) return;
        setCustomers(items);
        setStatus("ready");
      })
      .catch((cause) => {
        if (!active) return;
        setLoadError(cause?.message || "No se pudieron cargar los clientes de la base.");
        setStatus("error");
      });
    return () => {
      active = false;
    };
  }, [open, profile, reloadTick]);

  const close = () => {
    if (status === "loading") return;
    setFilters(defaultFilters);
    setLastDownload("");
    onClose?.();
  };

  const updateFilters = (updater) => {
    setLastDownload("");
    setFilters(updater);
  };

  const zoneDirectory = useMemo(
    () => collectExportZoneOptions(customers, zones),
    [customers, zones],
  );

  const exportEvaluation = useMemo(() => {
    if (status !== "ready") return { result: null, error: "" };
    try {
      return {
        result: filterCustomersForExport(customers, filters, { zones }),
        error: "",
      };
    } catch (cause) {
      return {
        result: null,
        error: cause?.message || "Revisá los filtros seleccionados.",
      };
    }
  }, [customers, filters, status, zones]);

  const selectedZoneOption = zoneDirectory.options.find((option) => option.value === filters.zone);
  const selectedZoneLabel = filters.zone === CUSTOMER_EXPORT_ZONE_NONE
    ? "Sin zona"
    : selectedZoneOption?.label || "";

  const isDefaultFilters =
    filters.zone === defaultFilters.zone
    && filters.datePreset === defaultFilters.datePreset
    && filters.fromDate === defaultFilters.fromDate
    && filters.toDate === defaultFilters.toDate
    && filters.onlyWhatsappReady === defaultFilters.onlyWhatsappReady;

  const exportedRows = exportEvaluation.result?.rows || [];
  const summary = exportEvaluation.result?.summary || null;

  const handleDownload = () => {
    if (!exportEvaluation.result || !exportedRows.length) return;
    const now = new Date();
    const fileName = buildCustomerExportFilename({
      format: filters.format,
      zone: filters.zone,
      zoneLabel: selectedZoneLabel,
      datePreset: filters.datePreset,
      fromDate: filters.fromDate,
      toDate: filters.toDate,
      now,
    });
    const content = filters.format === "json"
      ? buildCustomersExportJson(exportedRows, {
        now,
        filters: {
          zone: filters.zone === CUSTOMER_EXPORT_ZONE_ALL ? "Todas" : selectedZoneLabel,
          datePreset: filters.datePreset,
          fromDate: filters.fromDate || null,
          toDate: filters.toDate || null,
          onlyWhatsappReady: filters.onlyWhatsappReady,
        },
        summary,
      })
      : buildCustomersExportCsv(exportedRows);
    const mimeType = filters.format === "json"
      ? "application/json;charset=utf-8"
      : "text/csv;charset=utf-8";

    triggerBrowserDownload(content, fileName, mimeType);
    setLastDownload(`Archivo descargado: ${fileName} (${exportedRows.length} cliente(s)).`);
    onExported?.({ count: exportedRows.length, format: filters.format, fileName });
  };

  const footer = (
    <div className="fm-dialog-actions">
      <Button variant="secondary" disabled={status === "loading"} onClick={close}>Cerrar</Button>
      {!isDefaultFilters ? (
        <Button
          variant="secondary"
          disabled={status === "loading"}
          onClick={() => updateFilters((current) => ({ ...defaultFilters, format: current.format }))}
        >
          Ver todos
        </Button>
      ) : null}
      <Button
        data-olivia="customer.export.download"
        icon="Download"
        disabled={status !== "ready" || Boolean(exportEvaluation.error) || exportedRows.length === 0}
        onClick={handleDownload}
      >
        Descargar {filters.format.toUpperCase()} ({exportedRows.length})
      </Button>
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={close}
      title="Exportar clientes"
      description="Generá un archivo descargable listo para envíos masivos por WhatsApp. Por defecto incluye toda la base de clientes."
      footer={footer}
    >
      <div className="fm-customer-export">
        <div className="fm-customer-import__guide">
          <strong>Listo para mensajería masiva</strong>
          <span>
            Incluye teléfono en formato internacional de WhatsApp (549…), nombre y apellido, zona, enlace directo de WhatsApp y fecha de alta sin duplicados.
          </span>
        </div>

        {status === "loading" ? (
          <div className="fm-customer-export__loading">
            <Skeleton lines={5} />
            <p>Cargando toda la base de clientes…</p>
          </div>
        ) : null}

        {status === "error" ? (
          <Toast tone="error">
            <span>{loadError}</span>
            <Button variant="secondary" onClick={() => setReloadTick((value) => value + 1)}>Reintentar</Button>
          </Toast>
        ) : null}

        {status === "ready" ? (
          <>
            <div className="fm-customer-export__filters">
              <FormField label="Zona">
                <select
                  value={filters.zone}
                  onChange={(event) => updateFilters((current) => ({ ...current, zone: event.target.value }))}
                >
                  <option value={CUSTOMER_EXPORT_ZONE_ALL}>
                    Todas las zonas ({zoneDirectory.totalCount})
                  </option>
                  {zoneDirectory.options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}{option.active === false ? " (inactiva)" : ""} ({option.count})
                    </option>
                  ))}
                  {zoneDirectory.withoutZoneCount > 0 ? (
                    <option value={CUSTOMER_EXPORT_ZONE_NONE}>
                      Sin zona ({zoneDirectory.withoutZoneCount})
                    </option>
                  ) : null}
                </select>
              </FormField>

              <FormField label="Fecha de alta">
                <select
                  value={filters.datePreset}
                  onChange={(event) => updateFilters((current) => ({
                    ...current,
                    datePreset: event.target.value,
                    ...(event.target.value !== "custom" ? { fromDate: "", toDate: "" } : {}),
                  }))}
                >
                  {CUSTOMER_EXPORT_DATE_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>{preset.label}</option>
                  ))}
                </select>
              </FormField>

              <FormField label="Formato del archivo">
                <select
                  value={filters.format}
                  onChange={(event) => updateFilters((current) => ({ ...current, format: event.target.value }))}
                >
                  {CUSTOMER_EXPORT_FORMATS.map((option) => (
                    <option key={option.id} value={option.id}>{option.label}</option>
                  ))}
                </select>
              </FormField>
            </div>

            {filters.datePreset === "custom" ? (
              <div className="fm-customer-export__dates">
                <FormField label="Desde">
                  <input
                    type="date"
                    value={filters.fromDate}
                    onChange={(event) => updateFilters((current) => ({ ...current, fromDate: event.target.value }))}
                  />
                </FormField>
                <FormField label="Hasta">
                  <input
                    type="date"
                    value={filters.toDate}
                    onChange={(event) => updateFilters((current) => ({ ...current, toDate: event.target.value }))}
                  />
                </FormField>
              </div>
            ) : null}

            <label className="fm-customer-export__toggle">
              <input
                type="checkbox"
                checked={filters.onlyWhatsappReady}
                onChange={(event) => updateFilters((current) => ({ ...current, onlyWhatsappReady: event.target.checked }))}
              />
              <span>
                <strong>Solo clientes aptos para WhatsApp</strong>
                <small>Excluye clientes inactivos, bloqueados o sin teléfono móvil argentino válido.</small>
              </span>
            </label>

            {lastDownload ? <Toast tone="success">{lastDownload}</Toast> : null}
            {exportEvaluation.error ? <Toast tone="error">{exportEvaluation.error}</Toast> : null}

            {summary ? (
              <>
                <div className="fm-customer-import__summary fm-customer-export__summary">
                  <span><b>{summary.totalDatabase}</b>Total en base</span>
                  <span><b>{summary.matchedFilters}</b>Coinciden con filtros</span>
                  <span><b>{summary.whatsappReady}</b>Listos para WhatsApp</span>
                  <span><b>{summary.exported}</b>A exportar</span>
                </div>

                {summary.excludedNotReady > 0 || summary.missingDateCount > 0 ? (
                  <p className="fm-customer-export__note" role="status">
                    {summary.excludedNotReady > 0
                      ? `${summary.excludedNotReady} cliente(s) omitido(s) por estar inactivos, bloqueados o sin teléfono válido de WhatsApp. `
                      : ""}
                    {summary.missingDateCount > 0
                      ? `${summary.missingDateCount} cliente(s) sin fecha de alta registrada no entran en el filtro por fecha.`
                      : ""}
                  </p>
                ) : null}

                {exportedRows.length > 0 ? (
                  <div className="fm-customer-import__preview" aria-label="Vista previa de clientes a exportar">
                    <table>
                      <thead>
                        <tr>
                          <th>Telefono</th>
                          <th>Nombre y Apellido</th>
                          <th>Zona</th>
                          <th>Alta</th>
                          <th>WhatsApp</th>
                        </tr>
                      </thead>
                      <tbody>
                        {exportedRows.slice(0, 20).map((row) => (
                          <tr key={row.id || row.phone}>
                            <td>{row.phoneDisplay || row.phone}</td>
                            <td>{row.name || "—"}</td>
                            <td>{row.zone || "Sin zona"}</td>
                            <td>{row.createdAt || "Sin fecha"}</td>
                            <td>
                              <Badge tone={row.whatsappReady ? "success" : "neutral"}>
                                {row.whatsappReady ? "Listo" : "Revisar"}
                              </Badge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <small>
                      Vista previa de hasta 20 registros. El archivo descargado incluirá los {exportedRows.length} cliente(s) filtrados.
                    </small>
                  </div>
                ) : (
                  <Toast tone="info">No hay clientes que coincidan con los filtros elegidos.</Toast>
                )}
              </>
            ) : null}
          </>
        ) : null}
      </div>
    </Modal>
  );
}
