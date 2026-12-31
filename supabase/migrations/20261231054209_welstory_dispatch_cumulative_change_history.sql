-- Keep a private, immutable per-check history separate from the latest dispatch.
CREATE TABLE welstory_private.dispatch_change_round (
  ship_date date NOT NULL,
  checked_at timestamptz NOT NULL,
  previous_at timestamptz NOT NULL,
  events jsonb NOT NULL CHECK (jsonb_typeof(events)='array' AND jsonb_array_length(events)>0),
  restored boolean NOT NULL DEFAULT false,
  PRIMARY KEY (ship_date, checked_at),
  CHECK (previous_at < checked_at)
);
ALTER TABLE welstory_private.dispatch_change_round ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON welstory_private.dispatch_change_round FROM PUBLIC, anon, authenticated;

CREATE FUNCTION welstory_private.dispatch_line_diff(p_before jsonb,p_after jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
     'name',COALESCE(n->>'name',o->>'name'),
     'center',COALESCE(n->>'center',o->>'center'),
     'store',COALESCE(n->>'store',o->>'store'),
     'unit',COALESCE(n->>'unit',o->>'unit'),
     'before',(o->>'qty')::numeric,'after',(n->>'qty')::numeric,
     'beforeBoxKg',(o->>'boxKg')::numeric,'afterBoxKg',(n->>'boxKg')::numeric,
     'kind',CASE WHEN o IS NULL THEN 'added' WHEN n IS NULL THEN 'removed' ELSE 'changed' END
   ) ORDER BY COALESCE(n->>'key',o->>'key')),'[]'::jsonb)
  FROM jsonb_array_elements(p_before) o
  FULL JOIN jsonb_array_elements(p_after) n ON o->>'key'=n->>'key'
  WHERE o IS NULL OR n IS NULL OR o->'qty' IS DISTINCT FROM n->'qty'
    OR o->'boxKg' IS DISTINCT FROM n->'boxKg'
$$;
REVOKE ALL ON FUNCTION welstory_private.dispatch_line_diff(jsonb,jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION welstory_private.capture_dispatch_change_round()
RETURNS trigger LANGUAGE plpgsql SET search_path TO '' AS $$
DECLARE v_events jsonb;
BEGIN
  IF NEW.observed_at IS NOT DISTINCT FROM OLD.observed_at OR NEW.observed_at <= OLD.checked_at THEN
    RETURN NEW;
  END IF;
  v_events:=welstory_private.dispatch_line_diff(OLD.order_lines,NEW.order_lines);
  IF jsonb_array_length(v_events)>0 THEN
    INSERT INTO welstory_private.dispatch_change_round(ship_date,checked_at,previous_at,events)
    VALUES (NEW.ship_date,NEW.observed_at,OLD.checked_at,v_events)
    ON CONFLICT(ship_date,checked_at) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION welstory_private.capture_dispatch_change_round() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER dispatch_capture_change_round AFTER UPDATE OF observed_at ON welstory_private.dispatch_latest
FOR EACH ROW EXECUTE FUNCTION welstory_private.capture_dispatch_change_round();

CREATE OR REPLACE FUNCTION welstory_private.dispatch_payload(p_ship_date date,p_excel boolean)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO '' AS $$
DECLARE
  item welstory_private.dispatch_latest%rowtype;
  snap jsonb;
BEGIN
 SELECT * INTO item FROM welstory_private.dispatch_latest WHERE ship_date=p_ship_date;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',true,'snapshot',null); END IF;
 snap:=jsonb_build_object('observedAt',item.observed_at,'checkedAt',item.checked_at,'summary',item.summary,
   'additions',item.additions,'totalKg',item.total_kg,'hasExcel',item.excel_b64 IS NOT NULL);
 IF NOT COALESCE(p_excel,false) THEN
   snap:=snap||jsonb_build_object(
     'morning',welstory_private.dispatch_am_history(p_ship_date),
     'baselineAt',(SELECT max(baseline_at) FROM welstory_private.dispatch_baseline_audit WHERE ship_date=p_ship_date),
     'changeHistory',COALESCE((SELECT jsonb_agg(jsonb_build_object(
       'checkedAt',c.checked_at,'previousAt',c.previous_at,'events',c.events,'restored',c.restored
     ) ORDER BY c.checked_at)
       FROM welstory_private.dispatch_change_round c
       WHERE c.ship_date=p_ship_date AND NOT EXISTS (
         SELECT 1 FROM welstory_private.dispatch_baseline_audit b
         WHERE b.ship_date=c.ship_date AND b.baseline_at=c.checked_at
       )),'[]'::jsonb));
 END IF;
 RETURN jsonb_build_object('ok',true,'snapshot',snap,'excel',CASE WHEN p_excel THEN item.excel_b64 ELSE null END,
   'filename',CASE WHEN p_excel THEN item.filename ELSE null END);
END;
$$;
REVOKE ALL ON FUNCTION welstory_private.dispatch_payload(date,boolean) FROM PUBLIC, anon, authenticated;
