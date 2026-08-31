import { getNetworkStatus } from "../api";
import { useApiQuery } from "./useApiQuery";

export function useNetworkStatus() {
  return useApiQuery(getNetworkStatus);
}
