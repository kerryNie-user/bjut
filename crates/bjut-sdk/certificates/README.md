# 校园服务证书

`globalsign-rsa-ov-ssl-ca-2018.pem` 是 GlobalSign RSA OV SSL CA 2018 的公开中间证书，由 GlobalSign Root CA - R3 签发。它沿用本项目 v0.10.0 中 `apps/grade-archive/certificates` 下的同名文件，有效期为 2018 年 11 月 21 日至 2028 年 11 月 21 日（UTC）。

[通用 HTTP 客户端](../src/transport/mod.rs)和[绑定网卡的 HTTPS 连接](../src/transport/http.rs)在系统信任配置上加入这张证书，仍检查证书链和主机名。更换证书前应核对校园服务实际提供的证书链、颁发机构及有效期，两种连接方式都要重新验证。此目录仅供传输层使用，与桌面软件更新签名无关。
