//! All campus transports (including DNS) start with this socket factory.
//! An unavailable interface must never fall through to the default route.
use socket2::{Domain, Socket, Type};
#[cfg(not(target_os = "linux"))]
use std::num::NonZeroU32;
use std::{
    io,
    net::{Ipv4Addr, SocketAddrV4},
};
use tokio::net::{TcpSocket, TcpStream, UdpSocket};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Interface {
    #[cfg(target_os = "linux")]
    device: String,
    #[cfg(not(target_os = "linux"))]
    index: NonZeroU32,
    pub local: Ipv4Addr,
    pub servers: Vec<Ipv4Addr>,
}

pub(super) fn usable(ip: Ipv4Addr) -> bool {
    !ip.is_unspecified()
        && !ip.is_loopback()
        && !ip.is_link_local()
        && !ip.is_multicast()
        && !ip.is_broadcast()
        && !matches!(ip.octets(), [198, 18..=19, ..])
}

impl Interface {
    pub fn new(
        #[cfg(unix)] name: &str,
        #[cfg(windows)] index: u32,
        local: Ipv4Addr,
        servers: Vec<Ipv4Addr>,
    ) -> io::Result<Self> {
        if !usable(local) && !(cfg!(test) && local.is_loopback()) {
            return Err(io::ErrorKind::AddrNotAvailable.into());
        }
        #[cfg(target_os = "macos")]
        let index = {
            let name = std::ffi::CString::new(name)?;
            // SAFETY: name is NUL-terminated and lives through the call.
            unsafe { libc::if_nametoindex(name.as_ptr()) }
        };
        #[cfg(target_os = "linux")]
        if name.is_empty() || name.len() >= 16 || name.as_bytes().contains(&0) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let mut dns = Vec::new();
        for ip in servers {
            if usable(ip) && !dns.contains(&ip) {
                dns.push(ip);
            }
        }
        Ok(Self {
            #[cfg(target_os = "linux")]
            device: name.to_owned(),
            #[cfg(not(target_os = "linux"))]
            index: NonZeroU32::new(index).ok_or(io::ErrorKind::AddrNotAvailable)?,
            local,
            servers: dns,
        })
    }

    fn socket(&self, kind: Type) -> io::Result<Socket> {
        let socket = Socket::new(Domain::IPV4, kind, None)?;
        #[cfg(target_os = "macos")]
        socket.bind_device_by_index_v4(Some(self.index))?; // IP_BOUND_IF
        #[cfg(target_os = "linux")]
        socket.bind_device(Some(self.device.as_bytes()))?; // SO_BINDTODEVICE
        #[cfg(windows)]
        bind_windows(&socket, self.index)?;
        socket.bind(&SocketAddrV4::new(self.local, 0).into())?;
        socket.set_nonblocking(true)?;
        Ok(socket)
    }

    pub(super) fn udp(&self) -> io::Result<UdpSocket> {
        UdpSocket::from_std(self.socket(Type::DGRAM)?.into())
    }

    pub(super) async fn connect(&self, peer: SocketAddrV4) -> io::Result<TcpStream> {
        let socket = TcpSocket::from_std_stream(self.socket(Type::STREAM)?.into());
        socket.connect(peer.into()).await
    }

    #[cfg(test)]
    pub(crate) fn loopback() -> Self {
        #[cfg(target_os = "macos")]
        let device = "lo0";
        #[cfg(target_os = "linux")]
        let device = "lo";
        #[cfg(windows)]
        let device = 1; // IPv4 software loopback
        Self::new(device, Ipv4Addr::LOCALHOST, vec![]).unwrap()
    }
}

#[cfg(windows)]
fn bind_windows(socket: &Socket, index: NonZeroU32) -> io::Result<()> {
    use std::os::windows::io::AsRawSocket;
    use windows_sys::Win32::Networking::WinSock::{
        IP_UNICAST_IF, IPPROTO_IP, SOCKET_ERROR, WSAGetLastError, setsockopt,
    };
    // Winsock specifies a DWORD in network byte order for IP_UNICAST_IF.
    let bytes = index.get().to_be_bytes();
    // SAFETY: the socket and the entire DWORD are live until setsockopt returns.
    unsafe {
        if setsockopt(
            socket.as_raw_socket() as _,
            IPPROTO_IP,
            IP_UNICAST_IF,
            bytes.as_ptr(),
            bytes.len() as i32,
        ) == SOCKET_ERROR
        {
            return Err(io::Error::from_raw_os_error(WSAGetLastError()));
        }
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn both_protocols_bind_device_and_source_address() {
    let iface = Interface::loopback();
    for kind in [Type::DGRAM, Type::STREAM] {
        let sock = iface.socket(kind).unwrap();
        assert_eq!(
            sock.local_addr().unwrap().as_socket_ipv4().unwrap().ip(),
            &iface.local
        );
        #[cfg(target_os = "macos")]
        assert_eq!(sock.device_index_v4().unwrap(), Some(iface.index));
        #[cfg(target_os = "linux")]
        assert_eq!(
            sock.device().unwrap().as_deref(),
            Some(iface.device.as_bytes())
        );
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawSocket;
            use windows_sys::Win32::Networking::WinSock::{IP_UNICAST_IF, IPPROTO_IP, getsockopt};
            let mut bytes = [0u8; 4];
            let mut len = 4;
            // SAFETY: the writable buffer has precisely the advertised length.
            assert_eq!(
                unsafe {
                    getsockopt(
                        sock.as_raw_socket() as _,
                        IPPROTO_IP,
                        IP_UNICAST_IF,
                        bytes.as_mut_ptr(),
                        &mut len,
                    )
                },
                0
            );
            // Winsock returns the index in host order for getsockopt.
            assert_eq!(u32::from_ne_bytes(bytes), iface.index.get());
        }
    }
}
