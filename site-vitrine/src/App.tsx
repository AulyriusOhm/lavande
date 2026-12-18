import { ArrowDown, ArrowDownToLine, ArrowRight, Laptop, Mail, Server, Smartphone } from "lucide-react";
import { Download } from "@/components/download";
import { Gallery } from "@/components/gallery";
import { Layout } from "@/components/layout";
import { RELEASE_HISTORY, formatReleaseDate } from "@/lib/changelog";

function Postcard() {
  return (
    <div className="postcard" aria-hidden="true">
      <div className="fields" />
      <svg className="flight" viewBox="0 0 310 136" fill="none">
        <path
          d="M312 108C242 159 158 61 199 51C243 40 222 162 89 60"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeDasharray="5 8"
          strokeLinecap="round"
        />
        <g className="plane">
          <path d="M8 13 118 32 83 48 73 78 53 53Z" fill="#9275cc" />
          <path d="M8 13 118 32 82 45Z" fill="#fefcff" />
          <path d="M8 13 82 45 73 78Z" fill="#8663bf" />
          <path d="M8 13 73 78 66 52Z" fill="#573990" />
          <path d="M8 13 66 52 46 72Z" fill="#ceb8fb" />
        </g>
      </svg>
      <svg className="birds" viewBox="0 0 146 84" fill="currentColor">
        <path d="M8 28Q23 27 30 36Q35 24 50 21Q36 28 31 43Q24 33 8 28M78 11Q88 8 98 15Q103 6 115 5Q105 9 99 20Q89 13 78 11M73 55Q79 55 86 60Q91 54 100 54Q90 57 86 64Q82 59 73 55" />
      </svg>
    </div>
  );
}

function ServerSection() {
  return (
    <section className="server" id="serveur">
      <div className="wrap spread">
        <div className="diagram" aria-hidden="true">
          <svg viewBox="0 0 500 290" fill="none">
            <path id="to-server" d="M54 145H237" />
            <path id="to-pc" d="M237 145C346 145 298 64 434 64" />
            <path id="to-phone" d="M237 145C346 145 298 226 434 226" />
            {["to-server", "to-pc", "to-phone"].map((id, i) => (
              <circle key={id} r="5" fill="currentColor">
                <animateMotion
                  dur="3.6s"
                  begin={i === 0 ? "0s" : "1.8s"}
                  keyPoints="0;1;1"
                  keyTimes="0;0.5;1"
                  calcMode="linear"
                  repeatCount="indefinite"
                >
                  <mpath href={`#${id}`} />
                </animateMotion>
              </circle>
            ))}
          </svg>
          <span>
            <Mail />
            Vos boîtes
          </span>
          <span>
            <Server />
            Votre serveur
          </span>
          <span>
            <Laptop />
            PC & web
          </span>
          <span>
            <Smartphone />
            Android
          </span>
        </div>
        <div>
          <p className="kicker">Version client-serveur</p>
          <h2>
            Un serveur <em>chez vous.</em>
          </h2>
          <p>
            En mode autonome, Lavande se connecte directement à vos boîtes en IMAP et SMTP. Si vous utilisez
            plusieurs appareils, votre propre serveur peut relever le courrier même quand votre PC est éteint.
          </p>
          <p>
            Ouvrez le webmail dans un navigateur et associez votre téléphone par QR code. Vos appareils
            partagent alors les calendriers, les réglages IA et les résumés déjà calculés.
          </p>
          <a className="textlink" href="/auto-hebergement/">
            Découvrir l’auto-hébergement <ArrowRight />
          </a>
        </div>
      </div>
    </section>
  );
}

export function App() {
  const latest = RELEASE_HISTORY[0];
  return (
    <Layout>
      <Postcard />
      <section className="hero" aria-labelledby="intro">
        <h1 id="intro">
          Vos mails, <em>au calme.</em>
        </h1>
        <p>
          Lavande réunit vos boîtes mail, votre agenda et vos tâches. <br />
          Une application gratuite pour Linux et Android, avec ou sans IA.
        </p>
        <div className="hero-links">
          <a className="btn" href="#telecharger">
            <ArrowDownToLine />
            Télécharger Lavande
          </a>
          <a className="secondary" href="#fonctionnalites">
            Explorer l’application <ArrowDown />
          </a>
        </div>
      </section>
      <Gallery />
      <ServerSection />
      <Download />
      {latest && (
        <section className="wrap latest">
          <div>
            <p className="kicker">Notes de version</p>
            <h2>
              Lavande <em>{latest.version}</em>
            </h2>
            <time dateTime={latest.date}>{formatReleaseDate(latest.date)}</time>
          </div>
          <div>
            <h3>{latest.title}</h3>
            <p>{latest.summary ?? latest.groups[0]?.items[0]?.raw}</p>
            <a className="textlink" href={`/notes/#v${latest.version}`}>
              Lire les notes de version <ArrowRight />
            </a>
          </div>
        </section>
      )}
    </Layout>
  );
}
