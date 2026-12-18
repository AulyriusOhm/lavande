//! WebDAV plumbing shared by the CalDAV and CardDAV clients: URL policing,
//! multistatus parsing and the client-side shape of an answer.

use quick_xml::escape::unescape;
use quick_xml::events::Event;
use quick_xml::name::QName;
use quick_xml::Reader;
use reqwest::Url;

use crate::error::MailError;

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
