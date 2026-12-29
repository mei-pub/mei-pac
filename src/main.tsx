import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import TrayWindowApp from "./TrayWindowApp";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root not found");
}

const isTrayView = new URLSearchParams(window.location.search).get("view") === "tray";

createRoot(rootElement).render(
  <StrictMode>
    {isTrayView ? <TrayWindowApp /> : <App />}
  </StrictMode>
);
