/**
 * Onboarding première arrivée (lot UX2) : 3 écrans courts pour un nouvel
 * inscrit, puis arrivée directe dans le cercle.
 *
 * 1. Le cercle — un salon privé, juste ton groupe d'amis.
 * 2. Les questions — questions, dilemmes et votes ; le déblocage collectif :
 *    plus le groupe joue, plus l'île grandit et débloque de nouveaux jeux.
 * 3. Ta couleur, ton signe — couleur + symbole d'avatar (initiales +
 *    symbole simple, pas d'upload photo), avec aperçu en direct.
 *
 * Le parent fournit onComplete : il enregistre le choix via
 * PUT /api/profile (couleur + avatar + onboarded = true) et referme
 * l'onboarding. « Passer » enregistre les valeurs par défaut — un compte
 * qui passe ne revoit jamais l'onboarding.
 */
import { useState } from "react";
import { ArrowLeft, ArrowRight, Check, Sparkles, Users, MessageCircle } from "lucide-react";
import {
  AVATAR_SYMBOLS,
  DEFAULT_AVATAR_SYMBOL,
  DEFAULT_ONBOARDING_COLOR,
  ONBOARDING_COLORS,
  buildOnboardingSave,
  initialsFor,
} from "./onboarding-logic";

export type OnboardingChoice = { color: string; avatar: string };

const STEPS = [
  { title: "Ton cercle", caption: "1 / 3" },
  { title: "Les questions", caption: "2 / 3" },
  { title: "Ta couleur, ton signe", caption: "3 / 3" },
];

export function Onboarding({ name, onComplete }: { name: string; onComplete: (choice: OnboardingChoice) => Promise<void> }) {
  const [step, setStep] = useState(0);
  const [color, setColor] = useState(DEFAULT_ONBOARDING_COLOR);
  const [avatar, setAvatar] = useState(DEFAULT_AVATAR_SYMBOL);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function finish(choice: OnboardingChoice) {
    setSaving(true);
    setError("");
    try {
      await onComplete(buildOnboardingSave(choice.color, choice.avatar));
    } catch {
      setError("Impossible d'enregistrer pour le moment. Réessaie.");
      setSaving(false);
    }
  }

  return (
    <div className="onboarding-overlay" role="dialog" aria-label="Bienvenue dans Entre nous">
      <div className="onboarding-card">
        <div className="onboarding-top">
          <span className="brand-mark">EN</span>
          <span className="onboarding-step">{STEPS[step].caption} — {STEPS[step].title}</span>
        </div>

        {step === 0 && (
          <div className="onboarding-body">
            <div className="onboarding-icon"><Users size={26} /></div>
            <h2>Bienvenue{ name ? `, ${name}` : "" } !</h2>
            <p>
              Entre nous, c'est ton cercle : un salon privé, juste pour ton
              groupe d'amis. Ce qui se dit ici reste ici — personne d'autre
              ne voit vos échanges.
            </p>
            <p>
              Tu as été invité·e à rejoindre le cercle, ou tu viens de créer
              ton compte : on te présente les lieux en deux minutes.
            </p>
          </div>
        )}

        {step === 1 && (
          <div className="onboarding-body">
            <div className="onboarding-icon"><MessageCircle size={26} /></div>
            <h2>Des questions qui rapprochent</h2>
            <p>
              Chaque jour, le cercle propose des questions, des dilemmes et
              des votes secrets : ce que vous n'oseriez pas toujours vous
              demander en face.
            </p>
            <p>
              Et plus vous jouez ensemble, plus l'île grandit : chaque moment
              partagé débloque de nouveaux jeux et de nouveaux lieux pour
              tout le groupe, en même temps.
            </p>
          </div>
        )}

        {step === 2 && (
          <div className="onboarding-body">
            <div className="onboarding-preview" style={{ backgroundColor: color }} aria-label="Aperçu de ton avatar">
              <span className="onboarding-preview-initials">{initialsFor(name)}</span>
              <span className="onboarding-preview-symbol">{avatar}</span>
            </div>
            <h2>Ta couleur, ton signe</h2>
            <p>
              C'est comme ça que le cercle te reconnaîtra. Tu pourras changer
              ta couleur plus tard depuis ton profil.
            </p>
            <div className="onboarding-colors" role="group" aria-label="Choisis ta couleur">
              {ONBOARDING_COLORS.map((choice) => (
                <button
                  key={choice.id}
                  type="button"
                  className={"onboarding-color" + (color === choice.id ? " chosen" : "")}
                  style={{ backgroundColor: choice.id }}
                  onClick={() => setColor(choice.id)}
                  aria-label={"Couleur " + choice.label}
                  aria-pressed={color === choice.id}
                />
              ))}
            </div>
            <div className="onboarding-symbols" role="group" aria-label="Choisis ton symbole">
              {AVATAR_SYMBOLS.map((symbol) => (
                <button
                  key={symbol}
                  type="button"
                  className={"onboarding-symbol" + (avatar === symbol ? " chosen" : "")}
                  onClick={() => setAvatar(symbol)}
                  aria-label={"Symbole " + symbol}
                  aria-pressed={avatar === symbol}
                >
                  {symbol}
                </button>
              ))}
            </div>
          </div>
        )}

        {error && <p className="onboarding-error" role="alert">{error}</p>}

        <div className="onboarding-dots" aria-hidden="true">
          {STEPS.map((_, index) => (
            <span key={index} className={index === step ? "on" : index < step ? "done" : ""} />
          ))}
        </div>

        <div className="onboarding-actions">
          {step > 0 && (
            <button type="button" className="secondary-button" onClick={() => setStep(step - 1)} disabled={saving}>
              <ArrowLeft size={16} /> Retour
            </button>
          )}
          {step < 2 ? (
            <button type="button" className="primary-button" onClick={() => setStep(step + 1)}>
              Suivant <ArrowRight size={16} />
            </button>
          ) : (
            <button type="button" className="primary-button" onClick={() => void finish({ color, avatar })} disabled={saving}>
              <Check size={16} /> {saving ? "On t'installe…" : "Entrer dans le cercle"}
            </button>
          )}
        </div>
        <button type="button" className="onboarding-skip" onClick={() => void finish({ color: DEFAULT_ONBOARDING_COLOR, avatar: DEFAULT_AVATAR_SYMBOL })} disabled={saving}>
          <Sparkles size={13} /> Passer pour l'instant
        </button>
      </div>
    </div>
  );
}
