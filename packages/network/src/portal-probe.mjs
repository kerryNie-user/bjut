import { status } from './campus.mjs';

// SSIDs can be privacy-redacted on macOS. Identify wlgn through the physical
// Wi-Fi's DHCP resolver and its read-only session endpoint, never a public probe.
export async function probeCampusPortal({ statusImpl = status } = {}) {
  try {
    const result = await statusImpl();
    if (result.transport !== 'physical_wifi' || ![0, 1].includes(result.response?.result)) return null;
    return {
      state: result.response.result === 1 ? 'online' : 'captive',
      environment: 'campus',
      portalUrl: 'http://wlgn.bjut.edu.cn/',
      detection: 'physical_portal',
    };
  } catch { return null; }
}
