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
    text: "Consultez toutes vos boîtes au même endroit ou affichez les messages d’un seul compte. Les réponses d’une même conversation restent regroupées, avec leurs pièces jointes.",
  },
  {
    name: "agenda",
    label: "Agenda",
    icon: CalendarDays,
    text: "Sélectionnez une date dans un mail pour créer un rendez-vous. Retrouvez vos calendriers Google et CalDAV dans la même vue et importez vos fichiers ICS.",
  },
  {
    name: "planning",
    label: "Planification",
    icon: Columns3,
    text: "Créez une tâche à partir d’un mail et suivez son avancement dans le tableau. Quand une réponse arrive, vous pouvez mettre à jour le statut de la tâche directement depuis la conversation.",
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
          <p className="kicker">Intelligence artificielle</p>
          <h2>
            Résumés et aide <em>à la rédaction.</em>
          </h2>
          <p>
            Le résumé du matin met en avant les mails à traiter. Dans une conversation, demandez à l’IA de
            résumer les échanges, de préparer une réponse ou de reformuler votre brouillon.
          </p>
          <p>
            <em>« Confirme ma présence mardi à 14 h et ajoute la réunion à mon agenda. »</em>
          </p>
          <p>
            Avec cette consigne dans « Prompt IA », Lavande prépare une réponse et un rendez-vous. Vous
            pouvez relire le brouillon avant de l’envoyer et vérifier le créneau avant de l’enregistrer.
          </p>
          <details>
            <summary>Modèles compatibles et tri automatique</summary>
            <p>
              Lavande prend en charge OpenAI, GitHub Copilot et les API compatibles OpenAI, y compris pour
              les modèles que vous hébergez. Vous pouvez utiliser un modèle distinct pour le tri automatique
              et choisir les comptes et dossiers à analyser.
            </p>
          </details>
          <a className="textlink" href="/confidentialite/#ia">
            Quelles données reçoit le modèle ? <ArrowRight />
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
