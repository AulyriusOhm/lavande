import {
  ArrowLeft,
  ArrowRight,
  CalendarDays,
  Columns3,
  Download,
  Expand,
  Mail,
  Monitor,
  Moon,
  Smartphone,
  Sun,
  X,
} from "lucide-react";
import { useRef, useState } from "react";
import type { Theme } from "@/lib/theme-constants";
import { version } from "../../package.json";

const views = [
  {
    name: "inbox",
    label: "Courrier",
    icon: Mail,
    text: "Regroupez vos adresses dans une boîte de réception ou passez de l’une à l’autre. Répondez dans le fil, retrouvez une pièce jointe et chiffrez vos échanges avec PGP.",
  },
  {
    name: "agenda",
    label: "Agenda",
    icon: CalendarDays,
    text: "Un rendez-vous dans un mail ? Ouvrez-le dans l’agenda, vérifiez le créneau et ajoutez-le au bon calendrier. Lavande réunit Google Agenda, CalDAV et les fichiers ICS.",
  },
  {
    name: "planning",
    label: "Planification",
    icon: Columns3,
    text: "Transformez un mail en tâche, fixez une échéance et déplacez la carte dans le tableau. Le lien vers la conversation reste à portée de main.",
  },
] as const;

const shots = [
  ...views.flatMap((view) => [
    { name: `pc-${view.name}`, label: `${view.label} sur ordinateur` },
    { name: `mobile-${view.name}`, label: `${view.label} sur Android` },
  ]),
  { name: "pc-compose", label: "Rédaction sur ordinateur" },
  { name: "pc-settings", label: "Réglages IA sur ordinateur" },
  { name: "mobile-settings", label: "Comptes sur Android" },
];

function source(name: string, theme: Theme) {
  return `/shots/${name}-${theme}.webp?v=${version}`;
}

function Capture({ name, label, open }: { name: string; label: string; open: () => void }) {
  const phone = name.startsWith("mobile");
  return (
    <button
      className={`capture ${phone ? "phone" : "desktop"}`}
      onClick={open}
      aria-label={`Agrandir : ${label}`}
    >
      {(["light", "dark"] as const).map((theme) => (
        <img
          key={name + theme}
          className={theme}
          src={source(name, theme)}
          width={phone ? 780 : 1600}
          height={phone ? 1688 : 1000}
          alt={label}
          loading="lazy"
        />
      ))}
      <span>
        <Expand />
      </span>
    </button>
  );
}

export function Gallery() {
  const [view, setView] = useState<(typeof views)[number]>(views[0]);
  const [index, setIndex] = useState(0);
  const [variant, setVariant] = useState<Theme>("light");
  const dialog = useRef<HTMLDialogElement>(null);
  const shot = shots[index]!;
  function open(name: string) {
    const next = shots.findIndex((entry) => entry.name === name);
    if (next < 0) throw new Error(`Capture inconnue : ${name}`);
    setIndex(next);
    setVariant(document.documentElement.dataset.theme === "dark" ? "dark" : "light");
    dialog.current?.showModal();
  }
  function step(delta: number) {
    setIndex((current) => (current + delta + shots.length) % shots.length);
  }
  return (
    <>
      <section className="gallery" id="fonctionnalites" aria-label="Captures de Lavande">
        <div className="screens">
          <Capture
            name={`pc-${view.name}`}
            label={`${view.label} sur ordinateur`}
            open={() => open(`pc-${view.name}`)}
          />
          <Capture
            name={`mobile-${view.name}`}
            label={`${view.label} sur Android`}
            open={() => open(`mobile-${view.name}`)}
          />
        </div>
        <div className="choices" role="group" aria-label="Écran présenté">
          {views.map((item) => (
            <button key={item.name} aria-pressed={view === item} onClick={() => setView(item)}>
              <item.icon />
              {item.label}
            </button>
          ))}
        </div>
        <p aria-live="polite">{view.text}</p>
        <button className="textlink" onClick={() => open(`pc-${view.name}`)}>
          <Expand />
          Voir les {shots.length} captures
        </button>
      </section>
      <section id="ia" className="wrap spread intelligence">
        <div>
          <p className="kicker">IA facultative</p>
          <h2>
            Quel modèle lit <em>vos mails ?</em>
          </h2>
          <p>
            Aucun, si vous le souhaitez. Vous pouvez aussi demander un résumé du matin, faire corriger un
            brouillon ou repérer les tâches dans un fil de discussion. Choisissez OpenAI, GitHub Copilot ou
            votre propre modèle.
          </p>
          <details>
            <summary>Choisir son LLM</summary>
            <p>
              Dans Réglages → Intelligence artificielle, sélectionnez votre fournisseur. Pour un modèle que
              vous hébergez, choisissez « Custom », indiquez l’adresse de votre API compatible OpenAI, puis
              testez la connexion.
            </p>
          </details>
          <details>
            <summary>Décider de ce qui est analysé</summary>
            <p>
              Limitez l’analyse aux comptes et dossiers choisis. Le modèle de décision pour le tri automatique
              se règle séparément du LLM de rédaction. Le fournisseur reçoit les contenus nécessaires aux
              fonctions activées et peut facturer leur usage.
            </p>
          </details>
          <a className="textlink" href="/confidentialite/#ia">
            Données transmises au modèle <ArrowRight />
          </a>
        </div>
        <div className="setting">
          <Capture
            name="pc-settings"
            label="Choix du fournisseur et du modèle IA"
            open={() => open("pc-settings")}
          />
        </div>
      </section>
      <dialog
        ref={dialog}
        aria-label="Captures de l’application"
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") step(-1);
          if (event.key === "ArrowRight") step(1);
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget) dialog.current?.close();
        }}
      >
        <div className="viewer-bar">
          {shot.name.startsWith("pc") ? <Monitor /> : <Smartphone />}
          <strong aria-live="polite">
            {shot.label}
            {variant === "dark" && " · Orchidée"}
          </strong>
          <button
            className="icon"
            aria-label="Changer le thème de la capture"
            onClick={() => setVariant(variant === "light" ? "dark" : "light")}
          >
            {variant === "light" ? <Moon /> : <Sun />}
          </button>
          <a className="icon" href={source(shot.name, variant)} download aria-label="Télécharger la capture">
            <Download />
          </a>
          <button className="icon" aria-label="Fermer" onClick={() => dialog.current?.close()}>
            <X />
          </button>
        </div>
        <img key={shot.name + variant} loading="lazy" src={source(shot.name, variant)} alt={shot.label} />
        <div className="pager">
          <button className="icon" aria-label="Capture précédente" onClick={() => step(-1)}>
            <ArrowLeft />
          </button>
          {index + 1} / {shots.length}
          <button className="icon" aria-label="Capture suivante" onClick={() => step(1)}>
            <ArrowRight />
          </button>
        </div>
      </dialog>
    </>
  );
}
