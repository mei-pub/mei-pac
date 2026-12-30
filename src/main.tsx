import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import TrayWindowApp from "./TrayWindowApp";
import DiscoveryRadarWindowApp from "./DiscoveryRadarWindowApp";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root not found");
}

const view = new URLSearchParams(window.location.search).get("view");

createRoot(rootElement).render(
  <StrictMode>
    {view === "tray" ? (
      <TrayWindowApp />
    ) : view === "radar" ? (
      <DiscoveryRadarWindowApp />
    ) : (
      <App />
    )}
  </StrictMode>
);
