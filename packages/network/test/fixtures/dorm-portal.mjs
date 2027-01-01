// Synthetic dorm portal responses for src/dorm.mjs. See docs/network.md in the repository.
// Addresses, MACs and account values are synthetic; no live session response is stored.
export const DORM_LANDING = `<html><script>
v46ip='192.0.2.23'; ss5='192.0.2.23'; vlanid="0";
ss4="000000000000"; authloginport=801;
carrier='{"yys":{"data":[{"suffix":"@dx"},{"suffix":"@lt"}]}}';
</script><body></body></html>`;

export const DORM_CONFIG = {
  account_suffix: '@campus',
  account_prefix: '0',
  login_method: '1',
  check_online_method: '1',
  ep_http_port: '801',
  en_md5: '0',
  password_cut: '0',
};

export function dormPortalFixture({
  landing = DORM_LANDING,
  config = {},
  statusResult = { result: 0 },
  loginResult = { result: 1, msg: 'Portal协议认证成功！' },
  script = "var jsVersion='4.2.1';",
} = {}) {
  const requests = [];
  const fetchImpl = async (input) => {
    const url = new URL(input);
    const params = Object.fromEntries(url.searchParams);
    requests.push({ url: url.toString(), path: url.pathname, port: url.port, params });
    const jsonp = value => new Response(`${params.callback}(${JSON.stringify(value)});`, { headers: { 'content-type': 'application/javascript' } });
    if (['/a79.htm', '/a79.html', '/'].includes(url.pathname)) return new Response(landing);
    if (url.pathname === '/a40.js') return new Response(script);
    if (url.pathname === '/eportal/portal/page/loadConfig') return jsonp({ code: 1, data: { ...DORM_CONFIG, ...config } });
    if (['/eportal/portal/online_list', '/drcom/chkstatus'].includes(url.pathname)) return jsonp(statusResult);
    if (url.pathname === '/eportal/portal/login') return jsonp(loginResult);
    if (url.pathname === '/eportal/portal/logout') return jsonp({ result: 1 });
    return new Response('not found', { status: 404 });
  };
  return { fetchImpl, requests };
}
