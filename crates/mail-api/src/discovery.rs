//! `clientConfig v1.1` discovery: Thunderbird's ISPDB, then the domain's own
//! autoconfig document, then a probe of the usual host names.
//!
//! Answers are cached per domain; a failure is remembered for a few minutes
//! only, so a server that comes back is seen again quickly.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures::stream::{FuturesUnordered, StreamExt};
use lavande_mail::config::Encryption;
use lavande_mail::error::MailError;
use quick_xml::events::{BytesStart, Event};
use quick_xml::name::QName;
use quick_xml::Reader;
use rustls::pki_types::ServerName;
use rustls::{ClientConfig, RootCertStore};
use tokio::io::AsyncReadExt;
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_rustls::TlsConnector;

use crate::dns;
use crate::dto::{AuthKind, DiscoverResponse, Source, SuggestedEndpoint};

const ATTEMPT_TIMEOUT: Duration = Duration::from_secs(3);
const DISCOVERY_TIMEOUT: Duration = Duration::from_secs(8);
const HIGHER_PRIORITY_GRACE: Duration = Duration::from_millis(450);
const SUCCESS_TTL: Duration = Duration::from_secs(3600);
const FAILURE_TTL: Duration = Duration::from_secs(300);
const MAX_CACHED_DOMAINS: usize = 512;

const EMAIL_ADDRESS: &str = "%EMAILADDRESS%";
const EMAIL_LOCAL_PART: &str = "%EMAILLOCALPART%";
const EMAIL_DOMAIN: &str = "%EMAILDOMAIN%";

const IMAP_HOSTS: [&str; 3] = ["imap", "mail", ""];
const SMTP_HOSTS: [&str; 3] = ["smtp", "mail", ""];
const IMAP_PORT: u16 = 993;
const SMTP_TLS_PORT: u16 = 465;
const SMTP_STARTTLS_PORT: u16 = 587;

/// Where the chain looks. The tests swap the URLs for a local server.
#[derive(Clone, Debug)]
pub struct DiscoveryEndpoints {
    pub ispdb: String,
    pub autoconfig: String,
    pub well_known: String,
    pub plain_autoconfig: String,
    pub guess: bool,
}

impl Default for DiscoveryEndpoints {
    fn default() -> Self {
        Self {
            ispdb: "https://autoconfig.thunderbird.net/v1.1".to_string(),
            autoconfig: "https://autoconfig.{domain}/mail/config-v1.1.xml?emailaddress={email}"
                .to_string(),
            well_known:
                "https://{domain}/.well-known/autoconfig/mail/config-v1.1.xml?emailaddress={email}"
                    .to_string(),
            plain_autoconfig:
                "http://autoconfig.{domain}/mail/config-v1.1.xml?emailaddress={email}".to_string(),
            guess: true,
        }
    }
}

/// A usable `clientConfig`, placeholders included: the username is only
/// resolved against the address that asked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Config {
    pub provider: Option<String>,
    pub display_name: Option<String>,
    pub incoming: Server,
    pub outgoing: Server,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Server {
    pub host: String,
    pub port: u16,
    pub encryption: Encryption,
    pub username: String,
    pub auth: Vec<AuthKind>,
}

impl Server {
    /// `username` with the `clientConfig` placeholders replaced.
    pub fn username_for(&self, email: &str) -> String {
        let (local, domain) = email.rsplit_once('@').unwrap_or((email, ""));
        self.username
            .replace(EMAIL_ADDRESS, email)
            .replace(EMAIL_LOCAL_PART, local)
            .replace(EMAIL_DOMAIN, domain)
    }

    fn response(&self, email: &str) -> SuggestedEndpoint {
        SuggestedEndpoint {
            host: self.host.clone(),
            port: self.port,
            encryption: self.encryption,
            username: self.username_for(email),
        }
    }
}

#[derive(Clone)]
struct Template {
    source: Source,
    url: Option<String>,
    config: Config,
}

impl Template {
    fn response(&self, email: &str) -> DiscoverResponse {
        let mut auth = self.config.incoming.auth.clone();
        auth.extend(self.config.outgoing.auth.iter().copied());
        auth.sort();
        auth.dedup();
        DiscoverResponse {
            found: true,
            source: Some(self.source),
            url: self.url.clone(),
            provider: self.config.provider.clone(),
            display_name: self.config.display_name.clone(),
            incoming: Some(self.config.incoming.response(email)),
            outgoing: Some(self.config.outgoing.response(email)),
            auth,
            reason: None,
        }
    }
}

struct Entry {
    expires: Instant,
    config: Option<Template>,
}

pub struct Discovery {
    client: reqwest::Client,
    endpoints: DiscoveryEndpoints,
    tls: Arc<ClientConfig>,
    cache: Mutex<HashMap<String, Entry>>,
}

impl Discovery {
    pub fn new(endpoints: DiscoveryEndpoints) -> Result<Self, MailError> {
        let client = reqwest::Client::builder()
            .timeout(ATTEMPT_TIMEOUT)
            .user_agent(concat!("Lavande/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|error| MailError::Config(format!("client HTTP de découverte : {error}")))?;
        let roots = RootCertStore {
            roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
        };
        let tls = ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth();
        Ok(Self {
            client,
            endpoints,
            tls: Arc::new(tls),
            cache: Mutex::new(HashMap::new()),
        })
    }

    /// Never fails: "nothing found" is a normal answer, the address is assumed
    /// valid and `domain` already lowercased by the caller.
    pub async fn discover(&self, email: &str, domain: &str) -> DiscoverResponse {
        if let Some(cached) = self.cached(domain) {
            return match cached {
                Some(template) => template.response(email),
                None => {
                    DiscoverResponse::missing(format!("aucune configuration pour « {domain} »"))
                }
            };
        }
        let fetched = match timeout(DISCOVERY_TIMEOUT, self.fetch(email, domain)).await {
            Ok(fetched) => fetched,
            Err(_) => {
                tracing::debug!(domain, "découverte interrompue par le délai");
                return DiscoverResponse::missing(format!(
                    "délai de découverte dépassé pour « {domain} »"
                ));
            }
        };
        self.remember(domain, &fetched);
        match fetched {
            Some(template) => template.response(email),
            None => {
                DiscoverResponse::missing(format!("aucune configuration publiée pour « {domain} »"))
            }
        }
    }

    fn cached(&self, domain: &str) -> Option<Option<Template>> {
        let cache = self.cache.lock().unwrap_or_else(|error| error.into_inner());
        let entry = cache.get(domain)?;
        (entry.expires > Instant::now()).then(|| entry.config.clone())
    }

    fn remember(&self, domain: &str, config: &Option<Template>) {
        let ttl = if config.is_some() {
            SUCCESS_TTL
        } else {
            FAILURE_TTL
        };
        let entry = Entry {
            expires: Instant::now() + ttl,
            config: config.clone(),
        };
        let mut cache = self.cache.lock().unwrap_or_else(|error| error.into_inner());
        if cache.len() >= MAX_CACHED_DOMAINS {
            cache.clear();
        }
        cache.insert(domain.to_string(), entry);
    }

    async fn fetch(&self, email: &str, domain: &str) -> Option<Template> {
        let quoted = percent_encode(email);
        let ispdb = format!("{}/{}", self.endpoints.ispdb.trim_end_matches('/'), domain);
        let candidates = [
            (0usize, Source::Ispdb, ispdb),
            (
                1usize,
                Source::Autoconfig,
                fill(&self.endpoints.autoconfig, domain, &quoted),
            ),
            (
                2usize,
                Source::WellKnown,
                fill(&self.endpoints.well_known, domain, &quoted),
            ),
            (
                3usize,
                Source::Autoconfig,
                fill(&self.endpoints.plain_autoconfig, domain, &quoted),
            ),
        ];

        if let Some(template) = self.race_documents(email, &candidates).await {
            return Some(template);
        }
        if self.endpoints.guess {
            if let Some(template) = self.discover_srv(domain).await {
                return Some(template);
            }
            if let Some(template) = self.discover_mx(domain).await {
                return Some(template);
            }
            return self.probe(domain).await;
        }
        None
    }

    /// Runs the 4 HTTP `clientConfig` candidates in parallel and returns as soon
    /// as the highest-priority winner is known, without waiting for slower or
    /// firewalled endpoints to time out.
    async fn race_documents(
        &self,
        email: &str,
        candidates: &[(usize, Source, String)],
    ) -> Option<Template> {
        let mut pending = FuturesUnordered::new();
        for (priority, source, url) in candidates {
            let priority = *priority;
            let source = *source;
            let url = url.clone();
            pending.push(async move { (priority, self.document(&url, source, email).await) });
        }

        let mut best: Option<(usize, Template)> = None;
        let mut settled_higher = [false; 4];

        while !pending.is_empty() {
            let next = if let Some((best_prio, _)) = &best {
                // If every candidate with higher priority than `best_prio` has already
                // finished, return immediately. Otherwise wait briefly in case a
                // higher-priority source (e.g. ISPDB or HTTPS autoconfig) answers soon.
                if (0..*best_prio).all(|idx| settled_higher[idx]) {
                    break;
                }
                match timeout(HIGHER_PRIORITY_GRACE, pending.next()).await {
                    Ok(Some(item)) => item,
                    _ => break,
                }
            } else {
                match pending.next().await {
                    Some(item) => item,
                    None => break,
                }
            };

            let (priority, result) = next;
            if priority < settled_higher.len() {
                settled_higher[priority] = true;
            }
            if let Some(template) = result {
                let replace = best
                    .as_ref()
                    .map(|(best_prio, _)| priority < *best_prio)
                    .unwrap_or(true);
                if replace {
                    best = Some((priority, template));
                    if priority == 0 {
                        break;
                    }
                }
            }
        }

        best.map(|(_, template)| template)
    }

    async fn document(&self, url: &str, source: Source, email: &str) -> Option<Template> {
        let response = self.client.get(url).send().await.ok()?;
        if !response.status().is_success() {
            tracing::debug!(source = ?source, "document clientConfig absent");
            return None;
        }
        let body = response.text().await.ok()?;
        let mut config = parse(&body)?;
        normalize_template(&mut config, email);
        tracing::debug!(source = ?source, "document clientConfig retenu");
        Some(Template {
            source,
            url: Some(url.to_string()),
            config,
        })
    }

    async fn discover_srv(&self, domain: &str) -> Option<Template> {
        let imaps_name = format!("_imaps._tcp.{domain}");
        let imap_name = format!("_imap._tcp.{domain}");
        let submissions_name = format!("_submissions._tcp.{domain}");
        let submission_name = format!("_submission._tcp.{domain}");
        let autodiscover_name = format!("_autodiscover._tcp.{domain}");

        let (imaps, imap, submissions, submission, autodiscover) = tokio::join!(
            dns::lookup_srv(&imaps_name),
            dns::lookup_srv(&imap_name),
            dns::lookup_srv(&submissions_name),
            dns::lookup_srv(&submission_name),
            dns::lookup_srv(&autodiscover_name),
        );

        // OVHcloud Email Pro / Hosted Exchange advertise their cluster host
        // (`proX.mail.ovh.net` / `exX.mail.ovh.net`) via `_autodiscover._tcp`
        // while often leaving legacy `ssl0.ovh.net` records in `_imaps`/`_submission`.
        if let Some(config) = config_from_ovh_autodiscover(&autodiscover) {
            tracing::debug!(
                domain,
                imap = %config.incoming.host,
                smtp = %config.outgoing.host,
                "configuration OVH Pro/Exchange détectée par _autodiscover SRV"
            );
            return Some(Template {
                source: Source::DnsSrv,
                url: None,
                config,
            });
        }

        let incoming = imaps
            .first()
            .map(|r| probed(r.target.clone(), r.port, Encryption::Tls))
            .or_else(|| {
                imap.first().map(|r| {
                    let enc = if r.port == IMAP_PORT {
                        Encryption::Tls
                    } else {
                        Encryption::StartTls
                    };
                    probed(r.target.clone(), r.port, enc)
                })
            })?;

        let outgoing = submissions
            .first()
            .map(|r| probed(r.target.clone(), r.port, Encryption::Tls))
            .or_else(|| {
                submission.first().map(|r| {
                    let enc = if r.port == SMTP_TLS_PORT {
                        Encryption::Tls
                    } else {
                        Encryption::StartTls
                    };
                    probed(r.target.clone(), r.port, enc)
                })
            })?;

        tracing::debug!(
            domain,
            imap = %incoming.host,
            smtp = %outgoing.host,
            "configuration détectée par DNS SRV"
        );
        Some(Template {
            source: Source::DnsSrv,
            url: None,
            config: Config {
                provider: None,
                display_name: None,
                incoming,
                outgoing,
            },
        })
    }

    async fn discover_mx(&self, domain: &str) -> Option<Template> {
        let records = dns::lookup_mx(domain).await;
        for record in records {
            if let Some(config) = config_from_mx(&record.host) {
                tracing::debug!(
                    domain,
                    mx = %record.host,
                    provider = ?config.provider,
                    "configuration détectée par MX"
                );
                return Some(Template {
                    source: Source::Mx,
                    url: None,
                    config,
                });
            }
        }
        None
    }

    async fn probe(&self, domain: &str) -> Option<Template> {
        let imap_candidates = hosts(domain, &IMAP_HOSTS);
        let imap_results = futures::future::join_all(
            imap_candidates
                .iter()
                .map(|host| self.banner(host, IMAP_PORT, b"* OK")),
        )
        .await;
        let incoming = imap_candidates
            .into_iter()
            .zip(imap_results)
            .find_map(|(host, ok)| ok.then(|| probed(host, IMAP_PORT, Encryption::Tls)))?;

        let smtp_candidates = hosts(domain, &SMTP_HOSTS);
        let (tls_results, starttls_results) = tokio::join!(
            futures::future::join_all(smtp_candidates.iter().map(|host| self.banner(
                host,
                SMTP_TLS_PORT,
                b"220"
            )),),
            futures::future::join_all(
                smtp_candidates
                    .iter()
                    .map(|host| self.reachable(host, SMTP_STARTTLS_PORT)),
            ),
        );
        let outgoing = smtp_candidates
            .iter()
            .zip(tls_results)
            .find_map(|(host, ok)| ok.then(|| probed(host.clone(), SMTP_TLS_PORT, Encryption::Tls)))
            .or_else(|| {
                smtp_candidates
                    .iter()
                    .zip(starttls_results)
                    .find_map(|(host, ok)| {
                        ok.then(|| probed(host.clone(), SMTP_STARTTLS_PORT, Encryption::StartTls))
                    })
            })?;

        Some(Template {
            source: Source::Guess,
            url: None,
            config: Config {
                provider: None,
                display_name: None,
                incoming,
                outgoing,
            },
        })
    }

    /// Connects, hands the certificate to webpki and reads the greeting.
    async fn banner(&self, host: &str, port: u16, expected: &[u8]) -> bool {
        let attempt = async {
            let tcp = TcpStream::connect((host, port)).await.ok()?;
            let name = ServerName::try_from(host.to_string()).ok()?;
            let mut stream = TlsConnector::from(self.tls.clone())
                .connect(name, tcp)
                .await
                .ok()?;
            let mut buffer = [0u8; 128];
            let read = stream.read(&mut buffer).await.ok()?;
            Some(buffer[..read].starts_with(expected))
        };
        matches!(timeout(ATTEMPT_TIMEOUT, attempt).await, Ok(Some(true)))
    }

    async fn reachable(&self, host: &str, port: u16) -> bool {
        matches!(
            timeout(ATTEMPT_TIMEOUT, TcpStream::connect((host, port))).await,
            Ok(Ok(_))
        )
    }
}

fn probed(host: String, port: u16, encryption: Encryption) -> Server {
    Server {
        host,
        port,
        encryption,
        username: EMAIL_ADDRESS.to_string(),
        auth: Vec::new(),
    }
}

/// Replaces literal copies of the queried address (as returned by OVH
/// `mailconfig.ovh.net`) with `%EMAILADDRESS%` so the domain cache never leaks
/// one user's address to another user on the same domain.
fn normalize_template(config: &mut Config, email: &str) {
    if config.incoming.username.eq_ignore_ascii_case(email) {
        config.incoming.username = EMAIL_ADDRESS.to_string();
    }
    if config.outgoing.username.eq_ignore_ascii_case(email) {
        config.outgoing.username = EMAIL_ADDRESS.to_string();
    }
    if config
        .display_name
        .as_deref()
        .is_some_and(|name| name.eq_ignore_ascii_case(email))
    {
        config.display_name = None;
    }
    if config
        .provider
        .as_deref()
        .is_some_and(|name| name.eq_ignore_ascii_case(email))
    {
        config.provider = None;
    }
}

/// Detects OVHcloud Email Pro (`proX.mail.ovh.net`) or Hosted Exchange
/// (`exX.mail.ovh.net`) cluster hosts from `_autodiscover._tcp` SRV records.
pub fn config_from_ovh_autodiscover(records: &[dns::SrvRecord]) -> Option<Config> {
    let target = records.iter().find_map(|record| {
        let host = record
            .target
            .trim()
            .trim_end_matches('.')
            .to_ascii_lowercase();
        let prefix = host.strip_suffix(".mail.ovh.net")?;
        let digits = prefix
            .strip_prefix("pro")
            .or_else(|| prefix.strip_prefix("ex"))?;
        if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
            Some(host)
        } else {
            None
        }
    })?;

    Some(Config {
        provider: Some("OVHcloud".to_string()),
        display_name: Some("OVHcloud".to_string()),
        incoming: Server {
            host: target.clone(),
            port: IMAP_PORT,
            encryption: Encryption::Tls,
            username: EMAIL_ADDRESS.to_string(),
            auth: vec![AuthKind::Password],
        },
        outgoing: Server {
            host: target,
            port: SMTP_STARTTLS_PORT,
            encryption: Encryption::StartTls,
            username: EMAIL_ADDRESS.to_string(),
            auth: vec![AuthKind::Password],
        },
    })
}

/// Maps well-known mail hosting MX hostnames (Exchange Online / Microsoft 365,
/// Google Workspace, OVHcloud, Infomaniak, Gandi, iCloud, Fastmail, Zoho) to
/// their canonical IMAP/SMTP endpoints.
pub fn config_from_mx(mx_host: &str) -> Option<Config> {
    let host = mx_host.trim().trim_end_matches('.').to_ascii_lowercase();
    let matches_suffix = |suffix: &str| host == suffix || host.ends_with(&format!(".{suffix}"));

    let (provider, imap_host, imap_port, imap_enc, smtp_host, smtp_port, smtp_enc, auth) =
        if matches_suffix("mail.protection.outlook.com")
            || matches_suffix("olc.protection.outlook.com")
        {
            (
                "Microsoft 365 / Exchange Online",
                "outlook.office365.com",
                993,
                Encryption::Tls,
                "smtp.office365.com",
                587,
                Encryption::StartTls,
                vec![AuthKind::OAuth2],
            )
        } else if matches_suffix("google.com") || matches_suffix("googlemail.com") {
            (
                "Google Workspace",
                "imap.gmail.com",
                993,
                Encryption::Tls,
                "smtp.gmail.com",
                465,
                Encryption::Tls,
                vec![AuthKind::OAuth2],
            )
        } else if matches_suffix("mail.ovh.net") {
            (
                "OVHcloud",
                "ssl0.ovh.net",
                993,
                Encryption::Tls,
                "ssl0.ovh.net",
                465,
                Encryption::Tls,
                vec![AuthKind::Password],
            )
        } else if matches_suffix("infomaniak.ch") {
            (
                "Infomaniak",
                "mail.infomaniak.com",
                993,
                Encryption::Tls,
                "mail.infomaniak.com",
                465,
                Encryption::Tls,
                vec![AuthKind::Password],
            )
        } else if matches_suffix("gandi.net") {
            (
                "Gandi",
                "mail.gandi.net",
                993,
                Encryption::Tls,
                "mail.gandi.net",
                465,
                Encryption::Tls,
                vec![AuthKind::Password],
            )
        } else if matches_suffix("icloud.com") {
            (
                "iCloud Mail",
                "imap.mail.me.com",
                993,
                Encryption::Tls,
                "smtp.mail.me.com",
                587,
                Encryption::StartTls,
                vec![AuthKind::Password],
            )
        } else if matches_suffix("fastmail.com") || matches_suffix("messagingengine.com") {
            (
                "Fastmail",
                "imap.fastmail.com",
                993,
                Encryption::Tls,
                "smtp.fastmail.com",
                465,
                Encryption::Tls,
                vec![AuthKind::Password],
            )
        } else if matches_suffix("zoho.eu") {
            (
                "Zoho Mail EU",
                "imappro.zoho.eu",
                993,
                Encryption::Tls,
                "smtppro.zoho.eu",
                465,
                Encryption::Tls,
                vec![AuthKind::Password],
            )
        } else if matches_suffix("zoho.com") {
            (
                "Zoho Mail",
                "imappro.zoho.com",
                993,
                Encryption::Tls,
                "smtppro.zoho.com",
                465,
                Encryption::Tls,
                vec![AuthKind::Password],
            )
        } else {
            return None;
        };

    Some(Config {
        provider: Some(provider.to_string()),
        display_name: Some(provider.to_string()),
        incoming: Server {
            host: imap_host.to_string(),
            port: imap_port,
            encryption: imap_enc,
            username: EMAIL_ADDRESS.to_string(),
            auth: auth.clone(),
        },
        outgoing: Server {
            host: smtp_host.to_string(),
            port: smtp_port,
            encryption: smtp_enc,
            username: EMAIL_ADDRESS.to_string(),
            auth,
        },
    })
}

fn hosts(domain: &str, prefixes: &[&str]) -> Vec<String> {
    prefixes
        .iter()
        .map(|prefix| {
            if prefix.is_empty() {
                domain.to_string()
            } else {
                format!("{prefix}.{domain}")
            }
        })
        .collect()
}

fn fill(pattern: &str, domain: &str, email: &str) -> String {
    pattern
        .replace("{domain}", domain)
        .replace("{email}", email)
}

fn percent_encode(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                encoded.push(byte as char);
            }
            _ => encoded.push_str(&format!("%{byte:02X}")),
        }
    }
    encoded
}

/// The first `imap` server that declares a usable authentication wins, then
/// any `imap` server; `pop3` is ignored. `None` when the document is not usable
/// as an account.
pub fn parse(xml: &str) -> Option<Config> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut provider = None;
    let mut display_name = None;
    let mut servers: Vec<RawServer> = Vec::new();
    let mut current: Option<RawServer> = None;

    loop {
        match reader.read_event().ok()? {
            Event::Start(start) => {
                let name = start.name().into_inner();
                match name {
                    "emailProvider" => provider = attribute(&start, "id"),
                    "incomingServer" | "outgoingServer" => {
                        current = Some(RawServer {
                            kind: attribute(&start, "type").unwrap_or_default(),
                            ..RawServer::default()
                        });
                    }
                    "displayName" if current.is_none() => {
                        display_name = Some(reader.read_text(QName(name)).ok()?.trim().to_string());
                    }
                    "hostname" | "port" | "socketType" | "username" | "authentication" => {
                        let text = reader.read_text(QName(name)).ok()?.trim().to_string();
                        if let Some(server) = current.as_mut() {
                            server.set(name, text);
                        }
                    }
                    _ => {}
                }
            }
            Event::End(end) => {
                if matches!(end.name().into_inner(), "incomingServer" | "outgoingServer") {
                    if let Some(server) = current.take() {
                        servers.push(server);
                    }
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }

    let incoming = choose(&servers, "imap", IMAP_PORT, 143)?;
    let outgoing = choose(&servers, "smtp", SMTP_TLS_PORT, SMTP_STARTTLS_PORT)?;
    Some(Config {
        provider: display_name.clone().or(provider),
        display_name,
        incoming,
        outgoing,
    })
}

fn choose(servers: &[RawServer], kind: &str, ssl_port: u16, starttls_port: u16) -> Option<Server> {
    let candidates: Vec<&RawServer> = servers
        .iter()
        .filter(|server| server.kind.eq_ignore_ascii_case(kind))
        .collect();
    let preferred = candidates
        .iter()
        .find(|server| server.supported())
        .or_else(|| candidates.first())?;
    preferred.resolve(ssl_port, starttls_port)
}

fn attribute(start: &BytesStart<'_>, name: &str) -> Option<String> {
    start
        .attributes()
        .flatten()
        .find(|attribute| attribute.key.into_inner() == name)
        .map(|attribute| attribute.value.trim().to_string())
}

fn auth_kind(name: &str) -> Option<AuthKind> {
    let name = name.trim();
    if name.eq_ignore_ascii_case("oauth2") {
        Some(AuthKind::OAuth2)
    } else if name.eq_ignore_ascii_case("password-cleartext") || name.eq_ignore_ascii_case("plain")
    {
        Some(AuthKind::Password)
    } else {
        None
    }
}

#[derive(Default)]
struct RawServer {
    kind: String,
    host: Option<String>,
    port: Option<u16>,
    socket: Option<String>,
    username: Option<String>,
    auth: Vec<String>,
}

impl RawServer {
    fn set(&mut self, name: &str, value: String) {
        match name {
            "hostname" => self.host = Some(value),
            "port" => self.port = value.parse().ok(),
            "socketType" => self.socket = Some(value),
            "username" => self.username = Some(value),
            "authentication" => self.auth.push(value),
            _ => {}
        }
    }

    fn supported(&self) -> bool {
        self.auth
            .iter()
            .any(|declared| auth_kind(declared).is_some())
    }

    fn resolve(&self, ssl_port: u16, starttls_port: u16) -> Option<Server> {
        let host = self.host.as_deref()?.trim().to_ascii_lowercase();
        if host.is_empty() {
            return None;
        }
        let encryption = match self
            .socket
            .as_deref()
            .map(|socket| socket.trim().to_ascii_uppercase())
            .as_deref()
        {
            Some("STARTTLS") => Encryption::StartTls,
            Some("PLAIN") => Encryption::Plain,
            _ => Encryption::Tls,
        };
        let port = self.port.unwrap_or(match encryption {
            Encryption::StartTls => starttls_port,
            _ => ssl_port,
        });
        if port == 0 {
            return None;
        }
        let mut auth: Vec<AuthKind> = self
            .auth
            .iter()
            .filter_map(|declared| auth_kind(declared))
            .collect();
        auth.sort();
        auth.dedup();
        let username = self
            .username
            .as_deref()
            .map(str::trim)
            .filter(|username| !username.is_empty())
            .unwrap_or(EMAIL_ADDRESS);
        Some(Server {
            host,
            port,
            encryption,
            username: username.to_string(),
            auth,
        })
    }
}
