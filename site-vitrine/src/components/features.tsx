import { BentoCard, BentoGrid } from "@/components/magicui/bento-grid";
import { Icon, type IconName } from "@/components/icons";
import { PhoneShell } from "@/components/ui/phone-shell";
import { Reveal } from "@/components/ui/reveal";
import { SectionHead } from "@/components/ui/section-head";
import { ThemeShot } from "@/components/ui/theme-shot";
import { container, sectionPad } from "@/lib/layout";

function bentoIcon(name: IconName) {
  return function BentoIcon({ className }: { className?: string }) {
    return <Icon name={name} className={className} />;
  };
}

function WideShot({ name, alt }: { name: string; alt: string }) {
  return (
    <ThemeShot
      name={name}
      alt={alt}
      width={1600}
      height={1000}
      wrapperClassName="block h-full w-full"
      className="aspect-[16/10] w-full object-cover object-top transition-transform duration-700 group-hover:scale-[1.02]"
    />
  );
}

function PhoneShot({ name, alt }: { name: string; alt: string }) {
  return (
    <div className="relative flex aspect-[4/5] items-center justify-center overflow-hidden bg-[radial-gradient(85%_65%_at_50%_28%,var(--accent-soft),var(--surface)_78%)]">
      <PhoneShell className="relative w-[10.5rem] transition-transform duration-700 group-hover:scale-[1.02]">
        <ThemeShot
          name={name}
          alt={alt}
          width={780}
          height={1688}
          wrapperClassName="block w-full"
          className="block aspect-[390/844] w-full object-cover object-top"
        />
      </PhoneShell>
    </div>
  );
}

export function Features() {
  return (
    <section id="fonctionnalites" aria-labelledby="features-title" className={`relative ${sectionPad}`}>
      <div className={container}>
        <SectionHead index="01" kicker="Fonctionnalités" title="L’essentiel, sans détour" titleId="features-title">
          Lire, planifier, préparer la semaine — au même endroit, sur PC comme sur mobile. Pas de
          fenêtres éparpillées, pas d’onglets oubliés.
        </SectionHead>

        <Reveal className="mt-10">
          <BentoGrid>
            <BentoCard
              className="sm:col-span-2 lg:col-span-4"
              name="Mail, multi-onglets & équipe"
              Icon={bentoIcon("mail")}
              description="Boîtes unifiées (IMAP/SMTP, OAuth2 Google & Microsoft, autodétection DNS), jusqu’à 12 mails ouverts en onglets ou en fenêtres séparées sur PC, glisser-déposer intelligent d’images et pièces jointes, suivi « Répondu / Répondu par Prénom » promu en tête, OpenPGP et anti-spam Rspamd."
              tags={["Multi-onglets PC", "Suivi d’équipe", "Glisser-déposer", "OpenPGP"]}
              background={<WideShot name="pc-inbox" alt="Boîte de réception Lavande : comptes unifiés, résumé IA et fil de discussion ouvert dans le panneau de lecture." />}
            />
            <BentoCard
              className="lg:col-span-2"
              name="Agenda"
              Icon={bentoIcon("calendar")}
              description="Mois, semaine, jour et liste. Calendriers locaux, CalDAV, Google Agenda et ICS côte à côte. Réponses RSVP multi-calendriers et création depuis un mail."
              tags={["CalDAV", "Google Agenda", "ICS · RSVP"]}
              background={<PhoneShot name="mobile-agenda" alt="Agenda Lavande sur téléphone : vue du mois et rendez-vous de la journée." />}
            />
            <BentoCard
              className="lg:col-span-2"
              name="Planification"
              Icon={bentoIcon("columns")}
              description="Kanban 5 états sur PC avec recherche, filtres, ajout rapide par colonne et sous-tâches à progression automatique — synchronisé en liste filtrée sur mobile."
              tags={["Kanban 5 états", "Sous-tâches", "Suggestions"]}
              background={<PhoneShot name="mobile-planning" alt="Planification Lavande sur téléphone : tâches classées par état, suggestions issues des mails." />}
            />
            <BentoCard
              className="sm:col-span-2 lg:col-span-4"
              name="IA à votre main & actions sur sélection"
              Icon={bentoIcon("sparkles")}
              description="Résumés ciblés (boîtes partagées et équipe), clic droit sur n’importe quel passage pour préparer une tâche, un rendez-vous ou un brouillon, prompt multi-actions toujours soumis à votre validation. Branchez votre endpoint OpenAI, un modèle local ou GitHub Copilot."
              tags={["Actions sur sélection", "Prompt multi-actions", "Réécriture", "Endpoint au choix"]}
              background={<WideShot name="pc-compose" alt="Rédaction Lavande : suggestion de réponse et outils de réécriture assistée." />}
            />
            <BentoCard
              className="sm:col-span-2 lg:col-span-3"
              name="Environnements & bascule horaire"
              Icon={bentoIcon("shield")}
              description="Séparez Perso, Travail ou vos propres contextes en un raccourci (⌘⇧E sur PC, pilule sur mobile) : boîtes, agendas et tâches se filtrent à la volée, avec bascule automatique selon vos horaires et mise en sourdine des notifications hors plage."
              tags={["Perso / Travail", "Planning horaire", "Mode focus"]}
              background={<WideShot name="pc-planning" alt="Kanban Lavande sur PC : cinq colonnes, recherche, filtres et sous-tâches." />}
            />
            <BentoCard
              className="sm:col-span-2 lg:col-span-3"
              name="Auto-hébergement & sauvegardes .lavande"
              Icon={bentoIcon("server")}
              description="Déployez lavande-server clé en main via Docker (webmail, authentification locale Argon2id + 2FA TOTP ou OIDC, Rspamd, push) pour synchroniser tous vos appareils. Exportez et planifiez des sauvegardes chiffrées (.lavande, Argon2id + XChaCha20-Poly1305)."
              tags={["Docker", "Webmail + 2FA", "Archives .lavande"]}
              background={<WideShot name="pc-settings" alt="Réglages Lavande sur PC : comptes, environnements, sauvegarde chiffrée et serveur." />}
            />
          </BentoGrid>
        </Reveal>
      </div>
    </section>
  );
}
