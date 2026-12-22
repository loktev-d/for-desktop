use anyhow::{Result, ensure};
use ashpd::{
    PortalError,
    desktop::{
        PersistMode, ResponseError, Session,
        screencast::{CursorMode, Screencast, SourceType},
    },
};
use futures_util::StreamExt;
use std::{
    fmt,
    os::fd::{AsRawFd, OwnedFd},
    sync::Mutex,
    time::Duration,
};
use tokio::task::JoinHandle;

type ScreenSession = Session<'static, Screencast<'static>>;

#[derive(Debug)]
pub struct Cancelled;

impl fmt::Display for Cancelled {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Screen selection cancelled")
    }
}

impl std::error::Error for Cancelled {}

fn portal_error(err: anyhow::Error) -> anyhow::Error {
    match err.downcast_ref::<ashpd::Error>() {
        Some(
            ashpd::Error::Response(ResponseError::Cancelled)
            | ashpd::Error::Portal(PortalError::Cancelled(_) | PortalError::WindowDestroyed(_)),
        ) => Cancelled.into(),
        _ => err,
    }
}

struct Remote {
    fd: OwnedFd,
    node: u32,
    used: bool,
}

impl Remote {
    fn new(fd: OwnedFd, node: u32) -> Result<Self> {
        ensure!(node != u32::MAX && node != 0, "Invalid PipeWire node");
        Ok(Self {
            fd,
            node,
            used: false,
        })
    }

    fn source(&mut self) -> String {
        self.used = true;
        format!(
            "pipewiresrc name=capture fd={} path={} do-timestamp=true",
            self.fd.as_raw_fd(),
            self.node
        )
    }
}

async fn refresh_remote(
    remote: &Mutex<Remote>,
    open: impl Future<Output = Result<OwnedFd, ashpd::Error>>,
) -> Result<()> {
    if remote.lock().unwrap().used {
        let fd = tokio::time::timeout(Duration::from_secs(3), open).await??;
        let mut current = remote.lock().unwrap();
        current.fd = fd;
        current.used = false;
    }
    Ok(())
}

pub struct Portal {
    session: ScreenSession,
    proxy: Screencast<'static>,
    remote: Mutex<Remote>,
    closed: JoinHandle<()>,
}

async fn close_session(session: &ScreenSession) {
    let _ = tokio::time::timeout(Duration::from_secs(2), session.close()).await;
}

impl Portal {
    pub async fn open() -> Result<Self> {
        let proxy = Screencast::new().await?;
        let sources =
            proxy.available_source_types().await? & (SourceType::Monitor | SourceType::Window);
        ensure!(
            !sources.is_empty(),
            "Portal cannot share a window or display"
        );
        let cursor = match proxy.available_cursor_modes().await {
            Ok(modes) if modes.contains(CursorMode::Embedded) => CursorMode::Embedded,
            _ => CursorMode::Hidden,
        };
        let session = proxy.create_session().await?;
        let result = async {
            let mut closed = Box::pin(session.receive_closed().await?);
            let select = async {
                proxy
                    .select_sources(&session, cursor, sources, false, None, PersistMode::DoNot)
                    .await?
                    .response()?;
                let selection = proxy.start(&session, None).await?.response()?;
                let [stream] = selection.streams() else {
                    anyhow::bail!("Expected exactly one PipeWire source")
                };
                ensure!(
                    !matches!(stream.source_type(), Some(SourceType::Virtual)),
                    "Virtual display not requested"
                );
                let fd = proxy.open_pipe_wire_remote(&session).await?;
                Remote::new(fd, stream.pipe_wire_node_id())
            };
            tokio::select! {
                biased;
                _=closed.next()=>Err(Cancelled.into()),
                remote=select=>remote.map(|remote|(remote, closed)),
            }
        }
        .await;
        let (remote, mut events) = match result {
            Ok(remote) => remote,
            Err(err) => {
                close_session(&session).await;
                return Err(portal_error(err));
            }
        };
        let closed = tokio::spawn(async move {
            events.next().await;
        });
        Ok(Self {
            session,
            proxy,
            remote: Mutex::new(remote),
            closed,
        })
    }

    pub async fn prepare(&self) -> Result<()> {
        refresh_remote(
            &self.remote,
            self.proxy.open_pipe_wire_remote(&self.session),
        )
        .await
    }

    pub fn source(&self) -> String {
        self.remote.lock().unwrap().source()
    }
    pub fn valid(&self) -> bool {
        !self.closed.is_finished()
    }

    pub async fn close(self) {
        self.closed.abort();
        close_session(&self.session).await;
    }
}

impl Drop for Portal {
    fn drop(&mut self) {
        self.closed.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::net::UnixStream;

    #[test]
    fn cancellation_is_distinct_from_failure() {
        assert!(
            portal_error(ashpd::Error::Response(ResponseError::Cancelled).into()).is::<Cancelled>()
        );
        assert!(
            !portal_error(ashpd::Error::Response(ResponseError::Other).into()).is::<Cancelled>()
        );
    }

    #[tokio::test]
    async fn retries_reopen_remote_for_the_same_node() {
        let (first, next) = UnixStream::pair().unwrap();
        let initial = first.as_raw_fd();
        let replacement = next.as_raw_fd();
        let remote = Mutex::new(Remote::new(first.into(), 42).unwrap());
        refresh_remote(&remote, async { panic!("unexpected initial reopen") })
            .await
            .unwrap();
        assert!(
            remote
                .lock()
                .unwrap()
                .source()
                .contains(&format!("fd={initial} path=42 "))
        );
        refresh_remote(&remote, async { Ok(next.into()) })
            .await
            .unwrap();
        assert!(
            remote
                .lock()
                .unwrap()
                .source()
                .contains(&format!("fd={replacement} path=42 "))
        );
    }

    #[test]
    fn source_is_scoped_to_the_selected_node() {
        let (fd, other) = UnixStream::pair().unwrap();
        let raw = fd.as_raw_fd();
        let mut remote = Remote::new(fd.into(), 123).unwrap();
        assert_eq!(
            remote.source(),
            format!("pipewiresrc name=capture fd={raw} path=123 do-timestamp=true")
        );
        assert!(Remote::new(other.into(), u32::MAX).is_err());
    }
}
