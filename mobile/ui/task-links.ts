import { call } from "./bridge";

interface ExportedTaskLinks {
  text: string;
  count: number;
}

export async function loadTaskLinks(ids?: readonly string[]): Promise<ExportedTaskLinks> {
  if (ids?.length === 0) return { text: "", count: 0 };
  const result = await call<Partial<ExportedTaskLinks>>("tasks_export_links", ids ? { ids } : {});
  const text = result?.text?.trim() ?? "";
  return { text, count: result?.count ?? (text ? text.split("\n").length : 0) };
}
