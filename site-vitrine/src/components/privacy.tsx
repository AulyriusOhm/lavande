import { Layout } from "@/components/layout";

export function PrivacyPage() {
  return (
    <Layout>
      <article className="document">
        <p className="kicker">Mise à jour le 18 décembre 2026</p>
        <h1>
          Politique de <em>confidentialité.</em>
        </h1>
        <p>
          Lavande est un projet personnel développé par Roman. Le site lavande.lanro.eu distribue
          l’application et ses mises à jour. Il n’héberge pas votre courrier.
        </p>
        <h2 id="local-first">Où sont stockées vos données ?</h2>
        <p>
          <strong>En mode autonome,</strong> l’application communique directement avec vos fournisseurs de
          mail et de calendrier. Le service local conserve dans SQLite les en-têtes synchronisés, les messages
          ouverts et l’index de recherche. Les pièces jointes sont téléchargées à la demande. Les mots de
          passe et jetons sont conservés dans le trousseau du système ou dans un fichier local chiffré.
        </p>
        <p>
          <strong>En mode client-serveur,</strong> les applications et le webmail se connectent à l’instance
          que vous choisissez. Elle centralise les connexions aux fournisseurs, le cache des messages et
          calendriers, les tâches, les secrets des comptes et les résultats d’IA. Son administrateur contrôle
          la machine et les sauvegardes. N’utilisez qu’un serveur de confiance.
        </p>
        <p>
          Chaque appareil associé dispose d’un jeton révocable. Si les notifications ntfy sont configurées, le
          serveur envoie un signal de réveil sans sujet ni expéditeur. L’application interroge ensuite votre
          instance.
        </p>
        <h2 id="flux-mail">Fournisseurs et autorisations Google</h2>
        <p>
          Votre fournisseur traite votre courrier, que l’accès se fasse depuis votre appareil ou depuis votre
          serveur. Pour un compte Google, les autorisations demandées sont :
        </p>
        <ul>
          <li>
            <code>https://mail.google.com/</code> pour lire et envoyer du courrier ;
          </li>
          <li>
            <code>https://www.googleapis.com/auth/calendar</code> pour accéder à l’agenda ;
          </li>
          <li>
            <code>openid</code> et <code>email</code> pour identifier le compte autorisé.
          </li>
        </ul>
        <p>
          Lavande utilise ces accès pour les fonctions de messagerie et d’agenda. Google peut signaler une
          application non vérifiée. Vérifiez les autorisations avant d’accepter. Vous pouvez les retirer
          depuis <a href="https://myaccount.google.com/permissions">votre compte Google</a>.
        </p>
        <h2 id="ia">Données transmises aux modèles d’IA</h2>
        <p>
          Sans modèle configuré, Lavande n’envoie aucun message à un fournisseur d’IA.
          En mode autonome, votre appareil envoie les demandes au fournisseur choisi dans les réglages. En
          mode client-serveur, c’est votre serveur Lavande qui s’en charge. Certains fournisseurs facturent
          ces demandes.
        </p>
        <ul>
          <li>Le tri automatique peut transmettre l’expéditeur, la date, le sujet et un extrait du mail.</li>
          <li>
            Les résumés, analyses et suggestions de tâches ou de rendez-vous peuvent inclure le contenu des
            messages concernés.
          </li>
          <li>
            Avec « Prompt IA », le modèle reçoit votre consigne, les en-têtes et le texte du mail, même
            si vous sélectionnez un passage. Si l’agenda est activé, les titres et horaires de vos prochains
            rendez-vous peuvent aussi être transmis.
          </li>
          <li>
            La correction, la réécriture et la vérification avant envoi peuvent transmettre votre brouillon.
          </li>
        </ul>
        <p>
          Consultez les règles de conservation de votre fournisseur avant d’activer l’analyse de messages
          sensibles. Vous pouvez limiter le périmètre analysé et désactiver ces fonctions dans les réglages.
        </p>
        <h2 id="pgp">Chiffrement PGP</h2>
        <p>
          PGP est facultatif et se configure par compte. Il ne chiffre pas tous vos messages par défaut.
          Gardez une copie protégée de vos clés privées et vérifiez l’empreinte des clés de vos
          correspondants.
        </p>
        <h2 id="mises-a-jour">Site et mises à jour</h2>
        <p>
          Pour vérifier les mises à jour, l’application consulte{" "}
          <a href="/updates/latest.json">le manifeste de version</a>. Le serveur web journalise l’adresse IP,
          l’heure et l’URL demandée. Ces journaux ne sont ni analysés ni recoupés.
        </p>
        <p>
          Le site n’utilise ni cookies, ni traceurs, ni service de mesure d’audience. Seul le choix du thème
          est enregistré dans le stockage local du navigateur.
        </p>
        <h2 id="vos-droits">Suppression et contact</h2>
        <p>
          Retirez un compte depuis Réglages → Comptes pour supprimer ses données locales. Cela ne supprime pas
          la boîte chez le fournisseur. En mode serveur, pensez aussi aux données et sauvegardes détenues par
          l’administrateur de l’instance. Pour toute question, écrivez à{" "}
          <a href="mailto:lavande@lanro.eu">lavande@lanro.eu</a>.
        </p>
      </article>
    </Layout>
  );
}
