import { useLayoutEffect, useMemo, useState } from "react";
import { historicalLocationLabel } from "../warehouses/inventory-locations";

const noLabels: ReadonlyMap<string, string | null> = new Map();

export function useOperationLocationLabels(
  ids: readonly (string | null | undefined)[],
  eligible: ReadonlyMap<string, string>,
  directoryReady: boolean,
) {
  const requests = useMemo(() => new Map<string, Promise<string | null>>(), [eligible]);
  const [settled, setSettled] = useState<{ source: typeof requests; labels: typeof noLabels }>();
  const labels = settled?.source === requests ? settled.labels : noLabels;

  useLayoutEffect(() => {
    if (!directoryReady) return;
    let active = true;
    const missing = [...new Set(ids)].filter((id): id is string => Boolean(id && !eligible.has(id) && !labels.has(id)));
    if (!missing.length) return;

    const pending = missing.map(id => {
      let request = requests.get(id);
      if (!request) {
        request = window.warehouse.warehouses.locations.get({ id }).then(historicalLocationLabel, () => null);
        requests.set(id, request);
      }
      return request;
    });
    void Promise.all(pending).then(values => {
      if (!active) return;
      const next = new Map(labels);
      missing.forEach((id, index) => next.set(id, values[index]));
      setSettled({ source: requests, labels: next });
    });
    return () => { active = false; };
  }, [directoryReady, ids, eligible, labels, requests]);

  return labels;
}
