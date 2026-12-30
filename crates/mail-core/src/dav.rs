//! WebDAV plumbing shared by the CalDAV and CardDAV clients: URL policing,
//! multistatus parsing and the client-side shape of an answer.

use std::time::Duration;

use quick_xml::escape::unescape;
use quick_xml::events::Event;
use quick_xml::name::QName;
use quick_xml::Reader;
use reqwest::{Method, StatusCode, Url};

use crate::error::MailError;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_REDIRECTS: usize = 3;

/// Media type of a WebDAV request body.
pub(crate) const XML_TYPE: &str = "application/xml; charset=utf-8";

pub(crate) const PRINCIPAL_QUERY: &str = concat!(
    r#"<?xml version="1.0" encoding="utf-8"?>"#,
    r#"<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>"#
);

/// Deepest XML nesting accepted; a deeper answer is not a WebDAV one.
pub(crate) const MAX_XML_DEPTH: usize = 32;

/// Which client asks: error messages keep naming it.
#[derive(Clone, Copy, Debug)]
pub(crate) enum DavKind {
    Caldav,
    Carddav,
}

impl DavKind {
    pub(crate) fn error(self, message: impl Into<String>) -> MailError {
        let message = message.into();
        match self {
            DavKind::Caldav => MailError::Caldav(message),
            DavKind::Carddav => MailError::Carddav(message),
        }
    }

    fn name(self) -> &'static str {
        match self {
            DavKind::Caldav => "CalDAV",
            DavKind::Carddav => "CardDAV",
        }
    }
}

/// `true` when `target` is still on the host the credentials were given for:
/// a redirect to another host never carries them.
pub(crate) fn same_host(base: &Url, target: &Url) -> bool {
    base.host_str() == target.host_str()
}

/// Parses `raw`, then refuses anything but an `http`/`https` URL without
/// credentials: the caller's URL is fetched as is, only the scheme is policed.
pub(crate) fn endpoint(kind: DavKind, raw: &str) -> Result<Url, MailError> {
    let url = Url::parse(raw.trim())
        .map_err(|error| MailError::Config(format!("URL {} invalide : {error}", kind.name())))?;
    match url.scheme() {
        "http" | "https" => {}
        scheme => {
            return Err(MailError::Config(format!(
                "schéma d'URL refusé : « {scheme} » (http ou https)"
            )))
        }
    }
    if url.host_str().is_none() {
        return Err(MailError::Config(format!("URL {} sans hôte", kind.name())));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(MailError::Config(format!(
            "l'URL {} ne doit pas porter d'identifiants",
            kind.name()
        )));
    }
    Ok(url)
}

pub(crate) fn resolve(kind: DavKind, base: &Url, reference: &str) -> Result<Url, MailError> {
    let joined = base
        .join(reference.trim())
        .map_err(|error| kind.error(format!("lien WebDAV illisible : {error}")))?;
    endpoint(kind, joined.as_str())
}

/// Host and path of `url`: what an error message may show.
pub(crate) fn address(url: &Url) -> String {
    match (url.host_str(), url.port()) {
        (Some(host), Some(port)) => format!("{host}:{port}{}", url.path()),
        (Some(host), None) => format!("{host}{}", url.path()),
        (None, _) => url.path().to_string(),
    }
}

/// One `<response>` of a `multistatus` answer. Element names are compared on
/// their local part, so DAV, CalDAV and Apple namespaces are read alike.
#[derive(Debug, Default)]
pub(crate) struct DavResponse {
    values: Vec<(String, String)>,
    resource_types: Vec<String>,
}

impl DavResponse {
    fn value(&self, key: &str) -> Option<&str> {
        self.values
            .iter()
            .find(|(stored, _)| stored == key)
            .map(|(_, value)| value.as_str())
    }

    /// A property of `<prop>`, whatever the `propstat` nesting is.
    pub(crate) fn property(&self, name: &str) -> Option<&str> {
        let suffix = format!("/{name}");
        self.values
            .iter()
            .find(|(key, _)| key == name || key.ends_with(&suffix))
            .map(|(_, value)| value.as_str())
    }

    /// The `<href>` nested inside a property such as `calendar-home-set`.
    pub(crate) fn nested_href(&self, name: &str) -> Option<&str> {
        let suffix = format!("/{name}/href");
        self.values
            .iter()
            .find(|(key, _)| key.ends_with(&suffix))
            .map(|(_, value)| value.as_str())
    }

    pub(crate) fn href(&self) -> &str {
        self.value("href").unwrap_or_default()
    }

    pub(crate) fn has_resource_type(&self, kind: &str) -> bool {
        self.resource_types.iter().any(|stored| stored == kind)
    }
}

pub(crate) fn parse_multistatus(kind: DavKind, body: &str) -> Result<Vec<DavResponse>, MailError> {
    let mut reader = Reader::from_str(body);
    let mut responses: Vec<DavResponse> = Vec::new();
    let mut current: Option<DavResponse> = None;
    let mut stack: Vec<String> = Vec::new();
    let mut text = String::new();
    let mut root: Option<String> = None;

    loop {
        match reader.read_event() {
            Ok(Event::Start(start)) => {
                let name = local_name(start.name());
                if root.is_none() {
                    root = Some(name.clone());
                }
                if name == "response" {
                    current = Some(DavResponse::default());
                }
                if let Some(response) = current.as_mut() {
                    if stack.last().map(String::as_str) == Some("resourcetype") {
                        response.resource_types.push(name.clone());
                    }
                }
                if stack.len() == MAX_XML_DEPTH {
                    return Err(deep(kind));
                }
                text.clear();
                stack.push(name);
            }
            Ok(Event::Empty(start)) => {
                let name = local_name(start.name());
                if root.is_none() {
                    root = Some(name.clone());
                }
                if let Some(response) = current.as_mut() {
                    if stack.last().map(String::as_str) == Some("resourcetype") {
                        response.resource_types.push(name);
                    }
                }
            }
            Ok(Event::Text(chunk)) => {
                if current.is_some() {
                    text.push_str(&chunk);
                }
            }
            Ok(Event::GeneralRef(reference)) => {
                if current.is_some() {
                    text.push('&');
                    text.push_str(&reference);
                    text.push(';');
                }
            }
            Ok(Event::CData(chunk)) => {
                if current.is_some() {
                    text.push_str(&chunk);
                }
            }
            Ok(Event::End(end)) => {
                let name = local_name(end.name());
                stack.pop();
                let value = unescape(&text)
                    .map(|value| value.trim().to_string())
                    .unwrap_or_else(|_| text.trim().to_string());
                text.clear();
                if name == "response" {
                    if let Some(response) = current.take() {
                        responses.push(response);
                    }
                    continue;
                }
                let Some(index) = stack.iter().rposition(|name| name == "response") else {
                    continue;
                };
                let Some(response) = current.as_mut() else {
                    continue;
                };
                if !value.is_empty() {
                    let mut path: Vec<&str> =
                        stack[index + 1..].iter().map(String::as_str).collect();
                    path.push(&name);
                    response.values.push((path.join("/"), value));
                }
            }
            Ok(Event::Eof) => break,
            Ok(_) => {}
            Err(error) => return Err(kind.error(format!("réponse WebDAV illisible : {error}"))),
        }
    }
    if root.is_none() && !body.trim().is_empty() {
        return Err(kind.error("réponse WebDAV illisible : aucun élément XML"));
    }
    if !stack.is_empty() {
        return Err(kind.error("réponse WebDAV illisible : document tronqué"));
    }
    Ok(responses)
}

fn deep(kind: DavKind) -> MailError {
    kind.error(format!(
        "réponse WebDAV trop profonde (maximum {MAX_XML_DEPTH} niveaux)"
    ))
}

fn local_name(name: QName<'_>) -> String {
    name.local_name().into_inner().to_ascii_lowercase()
}

/// `PROPFIND`/`REPORT` are extensions of the standard methods.
pub(crate) fn method(name: &'static str) -> Method {
    Method::from_bytes(name.as_bytes()).expect("méthode WebDAV connue")
}

/// Shared HTTP plumbing for CalDAV/CardDAV: credentials, redirect policing and body caps.
pub(crate) struct DavClient {
    kind: DavKind,
    base: Url,
    username: String,
    password: String,
    http: reqwest::Client,
    default_limit: usize,
}

impl DavClient {
    pub(crate) fn new(
        kind: DavKind,
        base: &str,
        username: &str,
        password: &str,
        default_limit: usize,
    ) -> Result<Self, MailError> {
        let base = endpoint(kind, base)?;
        let username = username.trim();
        if username.is_empty() {
            return Err(MailError::Config(format!(
                "{} : nom d'utilisateur vide",
                kind.name()
            )));
        }
        if password.is_empty() {
            return Err(MailError::Config(format!(
                "{} : mot de passe vide",
                kind.name()
            )));
        }
        let http = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            // Le client suit lui-même les redirections : suivies par le client
            // HTTP, une 301 rejouerait la requête en GET et le corps DAV serait perdu.
            .redirect(reqwest::redirect::Policy::none())
            .user_agent(concat!("Lavande/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|error| kind.error(format!("client HTTP {} : {error}", kind.name())))?;
        Ok(Self {
            kind,
            base,
            username: username.to_string(),
            password: password.to_string(),
            http,
            default_limit,
        })
    }

    pub(crate) fn base(&self) -> &Url {
        &self.base
    }

    pub(crate) fn username(&self) -> &str {
        &self.username
    }

    pub(crate) async fn propfind(
        &self,
        url: &Url,
        depth: &str,
        body: &str,
    ) -> Result<DavAnswer, MailError> {
        self.send(
            DavCall::new(method("PROPFIND"), url.clone())
                .depth(depth)
                .xml(body),
        )
        .await
    }

    pub(crate) async fn send(&self, call: DavCall<'_>) -> Result<DavAnswer, MailError> {
        let limit = call.limit.unwrap_or(self.default_limit);
        let mut target = call.url.clone();
        for _ in 0..=MAX_REDIRECTS {
            let mut request = self.http.request(call.method.clone(), target.clone());
            if same_host(&self.base, &target) {
                request = request.basic_auth(&self.username, Some(&self.password));
            }
            if let Some(depth) = call.depth {
                request = request.header("Depth", depth);
            }
            if let Some((content_type, body)) = call.payload.as_ref() {
                request = request
                    .header("Content-Type", *content_type)
                    .body(body.clone());
            }
            for (name, value) in &call.headers {
                request = request.header(*name, value);
            }
            let response = request.send().await.map_err(|error| {
                self.kind
                    .error(format!("{} injoignable : {error}", address(&target)))
            })?;
            let status = response.status();
            if matches!(
                status,
                StatusCode::MOVED_PERMANENTLY
                    | StatusCode::FOUND
                    | StatusCode::TEMPORARY_REDIRECT
                    | StatusCode::PERMANENT_REDIRECT
            ) {
                let location = response
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_string)
                    .ok_or_else(|| {
                        self.kind.error(format!(
                            "{} redirige sans adresse ({})",
                            address(&target),
                            status.as_u16()
                        ))
                    })?;
                target = resolve(self.kind, &target, &location)?;
                continue;
            }
            let etag = response
                .headers()
                .get(reqwest::header::ETAG)
                .and_then(|value| value.to_str().ok())
                .map(str::to_string);
            let body = answer_body(self.kind, response, limit).await?;
            return Ok(DavAnswer {
                status,
                etag,
                body,
                url: target,
            });
        }
        Err(self
            .kind
            .error(format!("trop de redirections pour {}", address(&call.url))))
    }
}

pub(crate) struct DavCall<'a> {
    method: Method,
    url: Url,
    depth: Option<&'a str>,
    payload: Option<(&'a str, String)>,
    headers: Vec<(&'static str, String)>,
    limit: Option<usize>,
}

impl<'a> DavCall<'a> {
    pub(crate) fn new(method: Method, url: Url) -> Self {
        Self {
            method,
            url,
            depth: None,
            payload: None,
            headers: Vec::new(),
            limit: None,
        }
    }

    pub(crate) fn depth(mut self, depth: &'a str) -> Self {
        self.depth = Some(depth);
        self
    }

    pub(crate) fn xml(self, body: &'a str) -> Self {
        self.payload(XML_TYPE, body.to_string())
    }

    pub(crate) fn payload(mut self, content_type: &'a str, body: String) -> Self {
        self.payload = Some((content_type, body));
        self
    }

    pub(crate) fn header(mut self, name: &'static str, value: impl Into<String>) -> Self {
        self.headers.push((name, value.into()));
        self
    }

    pub(crate) fn limit(mut self, limit: usize) -> Self {
        self.limit = Some(limit);
        self
    }
}

pub(crate) struct DavAnswer {
    pub(crate) status: StatusCode,
    pub(crate) etag: Option<String>,
    pub(crate) body: String,
    pub(crate) url: Url,
}

async fn answer_body(
    kind: DavKind,
    mut response: reqwest::Response,
    limit: usize,
) -> Result<String, MailError> {
    let too_large = || {
        kind.error(format!(
            "réponse {} trop volumineuse (maximum {limit} octets)",
            kind.name()
        ))
    };
    if let Some(announced) = response.content_length() {
        if announced > limit as u64 {
            return Err(too_large());
        }
    }
    let mut buffer = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| kind.error(format!("réponse interrompue : {error}")))?
    {
        if buffer.len() + chunk.len() > limit {
            return Err(too_large());
        }
        buffer.extend_from_slice(&chunk);
    }
    String::from_utf8(buffer).map_err(|_| kind.error(format!("réponse {} non UTF-8", kind.name())))
}

pub(crate) fn ensure_authorized(
    kind: DavKind,
    status: StatusCode,
    url: &Url,
) -> Result<(), MailError> {
    match status {
        StatusCode::UNAUTHORIZED => Err(MailError::Auth(format!(
            "identifiants {} refusés par {} (401)",
            kind.name(),
            address(url)
        ))),
        StatusCode::FORBIDDEN => Err(MailError::Auth(format!(
            "accès {} interdit par {} (403)",
            kind.name(),
            address(url)
        ))),
        _ => Ok(()),
    }
}

#[cfg(test)]
pub(crate) async fn serve_status(
    answers: Vec<(&'static str, &'static str, u16, Option<&'static str>)>,
) -> Url {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("écoute");
    let address = listener.local_addr().expect("adresse locale");
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let answers = answers.clone();
            tokio::spawn(async move {
                let mut buffer = Vec::new();
                let mut chunk = [0u8; 4096];
                let mut length = 0usize;
                let mut head = None;
                while let Ok(read) = socket.read(&mut chunk).await {
                    if read == 0 {
                        break;
                    }
                    buffer.extend_from_slice(&chunk[..read]);
                    let text = String::from_utf8_lossy(&buffer).to_string();
                    if head.is_none() {
                        if let Some(end) = text.find("\r\n\r\n") {
                            length = text[..end]
                                .lines()
                                .find_map(|line| {
                                    let (name, value) = line.split_once(':')?;
                                    name.eq_ignore_ascii_case("content-length")
                                        .then(|| value.trim().parse::<usize>().ok())?
                                })
                                .unwrap_or(0);
                            head = Some(end + 4);
                        }
                    }
                    if let Some(start) = head {
                        if buffer.len() >= start + length {
                            break;
                        }
                    }
                }
                let request = String::from_utf8_lossy(&buffer).to_string();
                let mut parts = request
                    .lines()
                    .next()
                    .unwrap_or_default()
                    .split_whitespace();
                let method = parts.next().unwrap_or_default();
                let path = parts.next().unwrap_or_default();
                let key = format!("{method} {path}");
                let response = match answers.iter().find(|(route, _, _, _)| *route == key) {
                    Some((_, body, status, location)) => {
                        let location = match location {
                            Some(location) => format!("Location: {location}\r\n"),
                            None => String::new(),
                        };
                        format!(
                            "HTTP/1.1 {status} Status\r\n\
                             Content-Type: application/xml; charset=utf-8\r\n\
                             {location}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        )
                    }
                    None => "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\
                             Connection: close\r\n\r\n"
                        .to_string(),
                };
                let _ = socket.write_all(response.as_bytes()).await;
                let _ = socket.shutdown().await;
            });
        }
    });
    Url::parse(&format!("http://{address}/")).expect("URL")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(raw: &str) -> Url {
        Url::parse(raw).expect("URL")
    }

    #[test]
    fn a_redirect_keeps_the_credentials_on_the_original_host_only() {
        let base = url("https://dav.exemple.tld/dav/");
        assert!(same_host(
            &base,
            &url("https://dav.exemple.tld:8443/autre/")
        ));
        assert!(!same_host(&base, &url("https://ailleurs.tld/dav/")));
        assert!(!same_host(
            &base,
            &url("https://dav.exemple.tld.ailleurs.tld/dav/")
        ));
    }
}
