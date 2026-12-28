import { invoke } from "@tauri-apps/api/core";
import type { AppCapabilities } from "../types/ipc";

export async function getAppCapabilities(): Promise<AppCapabilities> {
  return invoke<AppCapabilities>("get_app_capabilities");
}
