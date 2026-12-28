$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
$adapters = @(Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' })
if ($env:BJUT_WIFI_ONLY -eq '1') {
    $adapters = @($adapters | Where-Object { $_.PhysicalMediaType -eq 'Native 802.11' -or $_.NdisPhysicalMedium -eq 9 -or $_.InterfaceType -eq 71 })
}
$usable = @($adapters | Select-Object -ExpandProperty ifIndex)
$route = Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' | Where-Object { $usable -contains $_.InterfaceIndex } | Sort-Object { $_.RouteMetric + $_.InterfaceMetric } | Select-Object -First 1
if ($null -eq $route) { throw 'No active physical adapter with an IPv4 default route' }
if ($env:BJUT_TRAFFIC -eq '1') {
    $device = $adapters | Where-Object { $_.ifIndex -eq $route.InterfaceIndex } | Select-Object -First 1
    $stats = $device | Get-NetAdapterStatistics
    if ($null -eq $stats) { throw 'No counter' }
    @{id=$device.ifIndex; rx=$stats.ReceivedBytes; tx=$stats.SentBytes} | ConvertTo-Json -Compress
    exit
}
$address = Get-NetIPAddress -InterfaceIndex $route.InterfaceIndex -AddressFamily IPv4 | Where-Object { $_.AddressState -eq 'Preferred' -and -not $_.SkipAsSource } | Select-Object -First 1 -ExpandProperty IPAddress
$adapter = Get-CimInstance Win32_NetworkAdapterConfiguration | Where-Object { $_.InterfaceIndex -eq $route.InterfaceIndex -and $_.IPEnabled } | Select-Object -First 1
@{localAddress=$address; dnsServers=@($adapter.DNSServerSearchOrder)} | ConvertTo-Json -Compress
