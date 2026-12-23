import { createRoot } from "react-dom/client";
import { WeightAdjustmentMenu, type WeightOptions } from "./app/weight-adjustment-menu";
import base from "./app/erp.css";
import fields from "./app/weight.css";

/** A distinct tree per ERP identity. Never reuse data after an account change. */
export function mount(host: HTMLElement, options: WeightOptions) {
  const element = document.createElement("div");
  const shadow = element.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = base + "\n" + fields;
  const container = document.createElement("div");
  shadow.append(style, container);
  host.replaceChildren(element);
  const root = createRoot(container);
  let active = true;
  async function request<T>(body: unknown) {
    if (!active) throw new Error("실중량조정 화면이 닫혔습니다.");
    const result = await options.request<T>(body);
    if (!active) throw new Error("계정이 변경되었습니다.");
    return result;
  }
  root.render(<WeightAdjustmentMenu {...options} request={request} />);
  return () => {
    active = false;
    root.unmount();
    element.remove();
  };
}
