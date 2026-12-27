import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/App";
import { isNativeApp } from "@/native-app";
import "./index.css";

function render() {
  const el = document.getElementById("root");
  if (!el) return;
  createRoot(el).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

if (isNativeApp()) void import("@/native").then((native) => native.startNative()).finally(render);
else render();
