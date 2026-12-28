$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[void][Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]
[void][Windows.UI.Notifications.ToastNotification,Windows.UI.Notifications,ContentType=WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]
$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('cn.local.grade-archive')
if ($notifier.Setting.ToString() -ne 'Enabled') { [Console]::Write('denied'); exit 0 }
$json = [Console]::In.ReadToEnd()
if ($json) {
    $notice = ConvertFrom-Json -InputObject $json
    $xml = [Windows.Data.Xml.Dom.XmlDocument]::new()
    $xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text/><text/></binding></visual></toast>')
    $nodes = $xml.GetElementsByTagName('text')
    $nodes.Item(0).InnerText = $notice.title
    $nodes.Item(1).InnerText = $notice.body
    $notifier.Show([Windows.UI.Notifications.ToastNotification]::new($xml))
}
[Console]::Write('granted')
