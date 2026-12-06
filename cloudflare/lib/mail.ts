import type { Env } from "./types";

// Envoi des e-mails transactionnels (vérification d'adresse et mot de passe
// oublié) via l'API HTTP de Resend.
//
// Plafond du compte Resend gratuit sans domaine vérifié : Resend ne livre les
// e-mails qu'à l'adresse du compte. L'appelant ne doit donc jamais prétendre
// que l'e-mail est parti quand Resend refuse l'envoi : sendMail renvoie
// { ok: false, error } et la route renvoie alors une erreur explicite
// (code email_not_deliverable) au client.

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

export interface MailResult {
  ok: boolean;
  error?: string;
}

// Expéditeur fourni par Resend pour les comptes sans domaine vérifié.
export const MAIL_FROM = "Entre nous <onboarding@resend.dev>";

// Boîte d'envoi en mémoire, utilisée uniquement quand aucune clé Resend n'est
// configurée (tests) : aucun appel réseau n'est fait et le test peut vérifier
// le contenu des e-mails envoyés.
export const testOutbox: MailMessage[] = [];

export function clearTestOutbox(): void {
  testOutbox.length = 0;
}

export async function sendMail(env: Env, message: MailMessage): Promise<MailResult> {
  const apiKey = env.RESEND_API_KEY;
  if (!apiKey) {
    testOutbox.push(message);
    return { ok: true };
  }
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: MAIL_FROM,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text ?? message.html.replace(/<[^>]+>/g, ""),
      }),
    });
    if (response.ok) return { ok: true };
    let detail = `Resend a refusé l'envoi (HTTP ${response.status})`;
    try {
      const data = (await response.json()) as { message?: string };
      if (data?.message) detail = data.message;
    } catch {
      // La réponse d'erreur n'est pas du JSON : garder le message générique.
    }
    return { ok: false, error: detail };
  } catch {
    return { ok: false, error: "Impossible de joindre le service d'envoi d'e-mails." };
  }
}
