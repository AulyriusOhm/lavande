import { ArrowRight } from "lucide-react";
import { Layout } from "@/components/layout";

export function SelfhostPage() {
  return (
    <Layout>
      <article className="document">
        <p className="kicker">Client-serveur</p>
        <h1>
          Héberger <em>Lavande.</em>
        </h1>
        <p>
          Le serveur Lavande relève votre courrier et vous permet de le consulter dans un navigateur. Vous
          gardez vos adresses et votre fournisseur de messagerie habituel.
        </p>
        <aside>
          <strong>Accès au code source.</strong> L’installation du serveur nécessite les sources de Lavande.
          La publication du dépôt est prévue. En attendant, les applications Linux et Android se connectent
          directement à vos comptes en IMAP et SMTP.
        </aside>
        <h2>Préparer la machine</h2>
        <p>
          Prévoyez une machine Linux avec Docker Compose, un nom de domaine et un accès HTTPS. Un mini-PC chez
          vous ou un VPS convient. SQLite, le cache et le coffre de secrets partagent le volume{" "}
          <code>/data</code>. Sauvegardez ce volume avec sa clé et protégez l’accès à vos copies.
        </p>
        <h2>Lancer le webmail</h2>
        <p>
          Depuis la racine des sources, copiez <code>docker/.env.example</code> dans <code>.env</code> et
          remplacez le domaine de cet exemple par le vôtre :
        </p>
        <pre>{`LAVANDE_DOMAIN=mail.exemple.fr
LAVANDE_MAIL_PUBLIC_URL=https://mail.exemple.fr`}</pre>
        <p>
          Pour laisser Caddy gérer les certificats, ouvrez les ports 80 et 443 sur votre machine et lancez :
        </p>
        <pre>{`docker compose --profile caddy up -d
docker compose ps`}</pre>
        <p>
          Si vous avez déjà un reverse proxy, utilisez <code>docker compose up -d</code>. Faites suivre le
          trafic HTTPS vers <code>127.0.0.1:8795</code> et désactivez la mise en tampon pour le flux
          d’événements <code>/api/events</code>.
        </p>
        <h2>Connecter ses appareils</h2>
        <ol>
          <li>
            Ouvrez votre webmail en HTTPS. Définissez le mot de passe maître, activez la double
            authentification TOTP et ajoutez vos comptes mail.
          </li>
          <li>
            Dans le webmail, ouvrez{" "}
            <strong>Réglages → Sécurité → Appareils connectés → Ajouter un appareil</strong>.
          </li>
          <li>
            Dans l’application, ouvrez <strong>Réglages → Connexion serveur</strong>. Scannez le QR code sur
            Android ou saisissez l’URL et le code à six caractères sur ordinateur.
          </li>
        </ol>
        <p>
          Vous pouvez révoquer chaque appareil séparément depuis le webmail. En mode serveur, les appareils
          utilisent les modèles d’IA configurés sur cette instance.
        </p>
        <h2>Anti-spam et notifications</h2>
        <p>
          Les profils Compose sont cumulables. Ajoutez <code>--profile rspamd</code> pour Rspamd et Valkey,
          puis installez et activez <strong>Anti-spam &amp; phishing</strong> dans Réglages → Extensions. Le profil{" "}
          <code>--profile ntfy</code> permet de réveiller Android à l’arrivée d’un mail sans inclure son
          contenu dans la notification de réveil.
        </p>
        <pre>docker compose --profile caddy --profile rspamd --profile ntfy up -d</pre>
        <p>
          Exposez ntfy en HTTPS et indiquez son adresse dans <code>LAVANDE_NTFY_URL</code>. Pour le SSO OIDC,
          les sauvegardes et les mises à jour, consultez <code>docs/SELFHOST.md</code> dans les sources.
        </p>
        <a className="textlink" href="/#telecharger">
          Télécharger les applications <ArrowRight />
        </a>
      </article>
    </Layout>
  );
}
