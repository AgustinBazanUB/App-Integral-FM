import { metricsByCategory } from "../../modules/locations/domain/operatingMetrics";
import { useMemo, useState } from "react";
import {
  DataTable,
  EmptyState,
  PageHeader,
  Panel,
  Skeleton,
  StatCard,
  Button,
} from "../../design-system";
import {
  applyMetricsFilters,
  buildMetricsCustomRange,
  buildMetricsDateRange,
  calculateMetrics,
} from "../../modules/locations/domain/metrics";
import {
  addArgentinaDays,
  argentinaDateKey,
  argentinaMonthKey,
  argentinaParts,
} from "../../modules/locations/domain/time";
import { useAuth } from "../AuthContext";
import { useLocation } from "../../router";
import MetricsFiltersPanel from "../components/MetricsFiltersPanel";
import BusinessMetricsCards from "../components/BusinessMetricsCards";
import { applyMetricsSection, metricsContactChannels, webTestSales } from "../../modules/locations/domain/metricsSections";
import { PaymentDonut, SalesLineChart } from "../components/MetricsVisuals";
import { formatMoney } from "../formatters";
import { useAsyncData } from "../hooks";
import { listSalesByRange } from "../services/dashboardService";
import {
  listDiscountsShared,
  listLocationsShared,
  listMasterProductsShared,
  listProductCategoriesShared,
} from "../services/sharedResources";

const initialFilterState = () => {
  const parts = argentinaParts();
  return {
    periodType: "month",
    day: argentinaDateKey(),
    month: argentinaMonthKey(),
    year: String(parts.year),
    from: argentinaDateKey(addArgentinaDays(new Date(), -29)),
    to: argentinaDateKey(),
    locationIds: [],
    sellerIds: [],
    categoryIds: [],
    productIds: [],
    discountIds: [],
    paymentMethods: [],
    channelIds: [],
    section: "all",
    locationType: "all",
  };
};

function rangeFromState(state) {
  if (state.periodType === "custom") return buildMetricsCustomRange(state.from, state.to);
  const value = state.periodType === "day" ? state.day : state.periodType === "year" ? state.year : state.month;
  return buildMetricsDateRange(state.periodType, value);
}

function sellerOptions(sales) {
  const sellers = new Map();
  (sales || []).forEach((sale) => {
    if (sale.sellerId) sellers.set(sale.sellerId, sale.sellerName || "Vendedor");
  });
  return [...sellers].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "es"));
}

function sortableRows(rows, sortBy) {
  const field = sortBy === "sales" ? "sales" : sortBy === "items" ? "items" : "total";
  return [...rows].sort((a, b) => Number(b[field] || 0) - Number(a[field] || 0) || String(a.name).localeCompare(String(b.name), "es"));
}

export default function SalesMetricsPage() {
  const { profile } = useAuth();
  const location = useLocation();
  const [filters, setFilters] = useState(()=>({...initialFilterState(),section:new URLSearchParams(location.search).get("channel") === "ecommerce" ? "ecommerce" : "all"}));
  const [locationSort, setLocationSort] = useState("total");
  const rangeState = useMemo(() => {
    try { return { range: rangeFromState(filters), error: null }; }
    catch (error) { return { range: null, error }; }
  }, [filters.periodType, filters.day, filters.month, filters.year, filters.from, filters.to]);

  const locationsResult = useAsyncData(() => listLocationsShared(profile), [profile.id]);
  const dimensionsResult = useAsyncData(async () => {
    const [products, categories, discounts] = await Promise.all([
      listMasterProductsShared(profile),
      listProductCategoriesShared(profile),
      listDiscountsShared(profile),
    ]);
    return { products, categories, discounts };
  }, [profile.id]);

  const locations = locationsResult.data || [];
  const selectedLocations = locations.filter(location => filters.locationIds.includes(location.id));
  const showRemainingStock = filters.section === "locations" && filters.locationIds.length === 1 && selectedLocations.length === 1;
  const locationIdsKey = locations.map((location) => location.id).sort().join(",");
  const selectedLocationKey = filters.locationIds.slice().sort().join(",");
  const salesQueryKey = `${profile.id}|${locationIdsKey}|${selectedLocationKey}|${rangeState.range?.start.toISOString()}|${rangeState.range?.end.toISOString()}`;
  const salesResult = useAsyncData(async () => {
    if (!locationsResult.data) return { queryKey: salesQueryKey, sales: [] };
    if (!rangeState.range) throw rangeState.error;
    const selected = filters.locationIds.length ? locations.filter(location => filters.locationIds.includes(location.id)).map(location => location.id) : null;
    // The service applies the user's permitted scope. Restrict only an explicit
    // location selection, so global reports also include warehouse-origin sales.
    const locationIds = selected || undefined;
    const sales = await listSalesByRange({
      profile,
      includeCancelled: true,
      useCache: false,
      locationIds,
      start: rangeState.range.start,
      end: rangeState.range.end,
    });
    return { queryKey: salesQueryKey, sales };
  }, [profile, locationsResult.data, salesQueryKey]);
  const sales = useMemo(() => salesResult.data?.queryKey === salesQueryKey ? salesResult.data.sales : [], [salesResult.data, salesQueryKey]);

  const dimensions = dimensionsResult.data || { products: [], categories: [], discounts: [] };
  const sellers = useMemo(() => sellerOptions(sales), [sales]);
  const categoryProductIds = useMemo(() => {
    if (!filters.categoryIds.length) return [];
    const categories = new Set(filters.categoryIds);
    return dimensions.products.filter((product) => categories.has(product.categoryId)).map((product) => product.id);
  }, [filters.categoryIds, dimensions.products]);

  const filteredSales = useMemo(() => {
    if (!rangeState.range) return [];
    return applyMetricsFilters(applyMetricsSection(sales, filters, locations), {
      sellerIds: filters.sellerIds,
      productIds: filters.productIds,
      categoryProductIds,
      categoryIds: filters.categoryIds,
      discountIds: filters.discountIds,
      paymentMethods: filters.paymentMethods,
    }, rangeState.range);
  }, [sales, rangeState.range, filters.section, filters.locationType, locations, filters.locationIds, filters.sellerIds, filters.productIds, categoryProductIds, filters.categoryIds, filters.discountIds, filters.paymentMethods, filters.channelIds]);

  const metrics = useMemo(
    () => rangeState.range ? calculateMetrics(filteredSales, rangeState.range) : null,
    [filteredSales, rangeState.range],
  );
  const testRows = useMemo(() => filters.section === "ecommerce" ? webTestSales(filteredSales) : [], [filters.section, filteredSales]);
  const locationRows = useMemo(() => metrics ? sortableRows(metrics.byLocation, locationSort) : [], [metrics, locationSort]);
  const productRows = metrics?.byProduct || [];
  const rankingRows = productRows.slice(0, 10).map((row, index) => ({ ...row, rank: index + 1 }));
  const loading = locationsResult.status === "loading" || dimensionsResult.status === "loading" || salesResult.status === "loading" || (salesResult.status === "ready" && salesResult.data?.queryKey !== salesQueryKey);
  const error = rangeState.error || locationsResult.error || dimensionsResult.error || salesResult.error;

  return (
    <div className="fm-page-enter fm-metrics-page">
      <PageHeader
        eyebrow="Métricas generales"
        title={{ all: "Ventas generales", locations: "Ventas por ubicación", ecommerce: "Ventas de la página web", channels: "Ventas por canal" }[filters.section]}
        description="Un único informe de ventas de productos. Elegí el tipo de venta, el período y los filtros que querés analizar."
      />

      <Panel title="Filtros" description="Ventas generales o una vista por ubicaciones, página web o canales." action={<Button variant="secondary" disabled={loading} onClick={() => salesResult.refresh().catch(() => {})}>Actualizar ventas</Button>}>
        <MetricsFiltersPanel
          state={filters}
          onChange={setFilters}
          locations={locations}
          channels={metricsContactChannels(sales)}
          sellers={sellers}
          categories={dimensions.categories}
          products={dimensions.products}
          discounts={dimensions.discounts}
          actualPayments={metrics?.byPayment || []}
          busy={loading}
        />
      </Panel>

      {loading ? <div className="fm-metrics-loading"><Skeleton lines={5} /><Skeleton lines={6} /></div> : null}
      {error ? <Panel><EmptyState icon="AlertTriangle" title="No se pudo cargar el análisis" description={error.message || "Revisá el período, la conexión y tus permisos."} /></Panel> : null}

      {!loading && !error && metrics ? (
        <>
          {testRows.length > 0 && (
            <Panel title="E-commerce · Ventas de prueba" description="Pagos de prueba aprobados. Estos pedidos quedan fuera de los totales comerciales.">
              <DataTable rows={testRows} columns={[
                { key: "date", label: "Fecha (Argentina)" },
                { key: "code", label: "Pedido", render: row => <span title={row.orderId}>{row.code}</span> },
                { key: "units", label: "Unidades" },
                { key: "total", label: "Importe con envío", render: row => formatMoney(row.total) },
                { key: "payment", label: "Pago" },
                { key: "stock", label: "Stock" },
              ]} />
            </Panel>
          )}
          <section className="fm-stat-grid fm-metrics-summary" aria-label="Resumen de ventas filtradas" aria-live="polite">
            <StatCard label="Total vendido" value={formatMoney(metrics.total)} hint="Importe final de ventas válidas" icon="CircleDollarSign" tone="olive" />
            <StatCard label="Cantidad de ventas" value={metrics.salesCount} hint="Ventas activas filtradas" icon="ReceiptText" />
            <StatCard label="Unidades vendidas" value={metrics.totalItems} hint="Suma de cantidades" icon="Boxes" tone="gold" />
            <StatCard label="Ticket promedio" value={formatMoney(metrics.ticket)} hint={metrics.salesCount ? "Total / ventas" : "Sin ventas"} icon="ChartNoAxesCombined" tone="wood" />
            <StatCard label="Total descuentos" value={formatMoney(metrics.discountTotal)} hint={`${metrics.discountedSales} ventas con descuento`} icon="Percent" tone="gold" />
          </section>

          <Panel title="Evolución de ventas" description={`Granularidad automática: ${metrics.timelineMode === "hour" ? "hora" : metrics.timelineMode === "day" ? "día" : metrics.timelineMode === "week" ? "semana" : "mes"}.`}>
            {metrics.timeline.length ? <SalesLineChart points={metrics.timeline} label="Evolución de ventas según los filtros seleccionados" /> : <EmptyState icon="ChartNoAxesCombined" title="Sin puntos para graficar" />}
          </Panel>

          <Panel title="Formas de pago" description="Distribución por monto cobrado; +2 pagos se reparte entre sus partes reales.">
            {metrics.byPayment.length ? <PaymentDonut rows={metrics.byPayment} total={metrics.total} /> : <EmptyState icon="CircleDollarSign" title="Sin pagos para mostrar" />}
          </Panel>

          <BusinessMetricsCards
            metrics={metrics}
            profile={profile}
            locations={selectedLocations}
            showHourly={false}
            showStock={showRemainingStock}
            stockFilters={{ productIds: filters.productIds, categoryIds: filters.categoryIds, categoryProductIds }}
          />

          <Panel title="Categorías" description="Unidades y subtotal de productos, antes de descuentos generales."><DataTable rows={metricsByCategory(filteredSales, dimensions.products, dimensions.categories)} columns={[{ key: "name", label: "Categoría" }, { key: "items", label: "Unidades" }, { key: "sales", label: "Ventas" }, { key: "total", label: "Subtotal", render: row => formatMoney(row.total) }]} empty={<EmptyState title="Sin categorías vendidas" />} /></Panel>

          <Panel title="Productos" description="El descuento y el neto por producto están disponibles para ventas con el desglose registrado.">
            <DataTable rows={productRows} columns={[
              { key: "name", label: "Producto" },
              { key: "items", label: "Unidades" },
              { key: "bonifiedUnits", label: "Bonificadas" },
              { key: "total", label: "Precio original total", render: (row) => formatMoney(row.total) },
              { key: "discount", label: "Descuento", render: (row) => row.netIncomplete ? "—" : formatMoney(row.discount) },
              { key: "net", label: "Neto", render: (row) => row.netIncomplete ? "—" : formatMoney(row.net) },
            ]} empty={<EmptyState icon="Boxes" title="Sin productos vendidos" />} />
          </Panel>

          <section className="fm-analysis-grid fm-metrics-analysis-grid">
            <Panel title="Canales comerciales" description="Origen de la operación; Venta Rápida es la herramienta de registro."><DataTable rows={metrics.byChannel} columns={[{ key: "name", label: "Canal" }, { key: "sales", label: "Ventas" }, { key: "total", label: "Monto", render: row => formatMoney(row.total) }]} empty={<EmptyState title="Sin ventas por canal" />} /></Panel>
            <Panel title="Origen físico del stock" description="Ubicaciones y depósitos desde los cuales salió la mercadería."><DataTable rows={metrics.byStockOrigin} columns={[{ key: "name", label: "Origen" }, { key: "type", label: "Tipo", render: row => row.type === "warehouse" ? "Depósito" : "Ubicación" }, { key: "total", label: "Monto asociado", render: row => formatMoney(row.total) }]} empty={<EmptyState title="Sin salidas por ventas" />} /></Panel>
          </section>

          <section className="fm-analysis-grid fm-metrics-analysis-grid">
            <Panel
              title="Detalle por ubicación"
              description="Monto, ventas y unidades por ubicación."
              action={<div className="fm-metrics-sort" role="group" aria-label="Ordenar ubicaciones">{[["total", "Monto"], ["sales", "Ventas"], ["items", "Unidades"]].map(([id, label]) => <button key={id} type="button" className={locationSort === id ? "is-active" : ""} aria-pressed={locationSort === id} onClick={() => setLocationSort(id)}>{label}</button>)}</div>}
            >
              <DataTable rows={locationRows} columns={[
                { key: "name", label: "Ubicación" },
                { key: "total", label: "Monto", render: (row) => formatMoney(row.total) },
                { key: "sales", label: "Ventas" },
                { key: "items", label: "Unidades" },
              ]} empty={<EmptyState icon="MapPin" title="Sin ubicaciones con ventas" />} />
            </Panel>

            <Panel title="Detalle por vendedor" description="Orden inicial por mayor total vendido.">
              <DataTable rows={metrics.bySeller} columns={[
                { key: "name", label: "Vendedor" },
                { key: "total", label: "Total", render: (row) => formatMoney(row.total) },
                { key: "sales", label: "Ventas" },
                { key: "items", label: "Unidades" },
                { key: "ticket", label: "Ticket", render: (row) => formatMoney(row.ticket) },
              ]} empty={<EmptyState icon="UsersRound" title="Sin vendedores con ventas" />} />
            </Panel>
          </section>

          <section className="fm-analysis-grid fm-metrics-analysis-grid">
            <Panel title="Ranking de productos" description="Reutiliza la misma agregación de Productos, sin volver a procesar las ventas.">
              <DataTable rows={rankingRows} columns={[
                { key: "rank", label: "#" },
                { key: "name", label: "Producto" },
                { key: "items", label: "Unidades" },
                { key: "total", label: "Monto", render: (row) => formatMoney(row.total) },
              ]} empty={<EmptyState icon="Boxes" title="Sin ranking disponible" />} />
            </Panel>

            <Panel title="Descuentos aplicados" description="Diferencia descuentos configurados y manuales cuando esa información existe en la venta.">
              <DataTable rows={metrics.byDiscount.map((row) => ({ ...row, percentage: metrics.salesCount ? row.sales / metrics.salesCount * 100 : 0 }))} columns={[
                { key: "name", label: "Descuento" },
                { key: "source", label: "Origen", render: (row) => ({ manual: "Manual", gift: "Producto bonificado" })[row.source] || "Guardado" },
                { key: "sales", label: "Usos" },
                { key: "salesTotal", label: "Vendido asociado", render: (row) => formatMoney(row.salesTotal || 0) },
                { key: "total", label: "Descontado", render: (row) => formatMoney(row.total) },
                { key: "percentage", label: "% ventas", render: (row) => `${row.percentage.toFixed(1)} %` },
              ]} empty={<EmptyState icon="Percent" title="Sin descuentos aplicados" />} />
            </Panel>
          </section>

          {!metrics.salesCount ? <Panel><EmptyState icon="ReceiptText" title={testRows.length ? "Sin ventas comerciales para estos filtros" : "No hay ventas para estos filtros"} description="Modificá el período o alguna dimensión para ampliar el conjunto analizado." /></Panel> : null}
        </>
      ) : null}
    </div>
  );
}
