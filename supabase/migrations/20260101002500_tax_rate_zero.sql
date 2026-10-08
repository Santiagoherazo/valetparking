-- =====================================================================
-- 25. Cobro unico: el IVA deja de ser 19%
--
-- El cliente ya daba tax_rate 0 al crear un servicio, pero eso no bastaba:
-- el impuesto no lo calcula la web, lo calcula la base en
-- `recalculate_order_totals()`, leyendo `services.tax_rate`. Seguian en 19%
-- tres sitios:
--
--   1. el DEFAULT de la columna (cualquier alta a mano volvia a 0.19),
--   2. las cinco filas del catalogo,
--   3. el seed, que las volvia a poner en 0.19 al rehacer el entorno.
--
-- Se cierra de una vez. Las ordenes abiertas se recalculan para que el
-- operador vea el cobro correcto en cuanto entre; las cerradas conservan
-- el total con el que se cobraron.
-- =====================================================================

alter table public.services alter column tax_rate set default 0;

update public.services
   set tax_rate = 0
 where tax_rate <> 0;

select public.recalculate_order_totals(o.id)
  from public.orders o
 where o.status in ('PENDING', 'IN_PROGRESS');
