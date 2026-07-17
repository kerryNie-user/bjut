import { createServer } from "node:http";

export async function startPortalFixtures() {
  const requests = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://fixture");
    requests.push({ path: url.pathname, params: Object.fromEntries(url.searchParams) });
    const callback = url.searchParams.get("callback") || "fixture";
    response.setHeader("content-type", "application/javascript");

    if (url.pathname === "/a79.htm") {
      response.setHeader("content-type", "text/html");
      response.end(`<script>v46ip='10.126.71.103'; vlanid="0"; ss4="000000000000"; authloginport=${server.address().port};</script>`);
      return;
    }
    if (url.pathname === "/a40.js") {
      response.end("var jsVersion='4.2.1';");
      return;
    }
    if (url.pathname === "/eportal/portal/page/loadConfig") {
      response.end(`${callback}(${JSON.stringify({
        code: 1,
        data: {
          account_suffix: "@campus",
          login_method: "1",
          ep_http_port: String(server.address().port),
        },
      })});`);
      return;
    }
    if (url.pathname === "/eportal/portal/login") {
      response.end(`${callback}({"result":1,"msg":"Portal协议认证成功！"});`);
      return;
    }
    if (url.pathname === "/eportal/portal/logout") {
      response.end(`${callback}({"result":1,"msg":"注销成功"});`);
      return;
    }
    if (url.pathname === "/drcom/login") {
      response.end(`${callback}({"result":1,"msg":"登录成功"});`);
      return;
    }
    if (url.pathname === "/drcom/chkstatus") {
      response.end(`${callback}({"result":0});`);
      return;
    }
    if (url.pathname === "/drcom/logout") {
      response.end(`${callback}({"result":1,"msg":"注销成功"});`);
      return;
    }
    response.statusCode = 404;
    response.end("not found");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    dormUrl: `${base}/a79.htm`,
    requests,
    close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}
