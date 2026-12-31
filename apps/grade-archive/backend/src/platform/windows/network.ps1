$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
$adapters = @(Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' })
if ($env:BJUT_WIFI_ONLY -eq '1') {
    $adapters = @($adapters | Where-Object { $_.PhysicalMediaType -eq 'Native 802.11' -or $_.NdisPhysicalMedium -eq 9 -or $_.InterfaceType -eq 71 })
}
$usable = @($adapters | Select-Object -ExpandProperty ifIndex)
$routes = Get-NetRoute -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue | Where-Object { $usable -contains $_.InterfaceIndex } | Sort-Object { $_.RouteMetric + $_.InterfaceMetric }
$indices = @(@($routes | ForEach-Object { $_.InterfaceIndex }) + $usable | Select-Object -Unique)
if ($env:BJUT_TRAFFIC -eq '1') {
    $device = $adapters | Where-Object { $_.ifIndex -eq $indices[0] } | Select-Object -First 1
    $stats = $device | Get-NetAdapterStatistics
    if ($null -eq $stats) { throw 'No counter' }
    @{id=$device.ifIndex; rx=$stats.ReceivedBytes; tx=$stats.SentBytes} | ConvertTo-Json -Compress
    exit
}
$result = @(foreach ($index in $indices) {
    $address = Get-NetIPAddress -InterfaceIndex $index -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.AddressState -eq 'Preferred' -and -not $_.SkipAsSource } | Select-Object -First 1 -ExpandProperty IPAddress
    if (-not $address) { continue }
    $dns = Get-DnsClientServerAddress -InterfaceIndex $index -AddressFamily IPv4 -ErrorAction SilentlyContinue
    @{interfaceIndex=[uint32]$index; localAddress=$address; dnsServers=@($dns.ServerAddresses)}
})
ConvertTo-Json -InputObject $result -Compress
