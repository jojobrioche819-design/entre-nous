import { useCallback, useEffect, useState } from 'react';
import { api } from './cloudflare-client';
import { Feather, Heart, Send, Sparkles } from 'lucide-react';

type Member = { userId: string; name: string };
type Bond = {
  id: string;
  fromUserId: string;
  fromName: string;
  toUserId: string;
  toName: string;
  kind: 'quality' | 'memory' | 'thanks';
  text: string;
  createdAt: number;
};

type Props = {
  roomId: string;
  members: Member[];
  currentUserId: string;
  lettersUnlocked?: boolean;
};

const labels = {
  quality: 'UNE QUALITÉ REMARQUÉE',
  memory: 'UN SOUVENIR PARTAGÉ',
  thanks: 'UN MERCI À DIRE',
};

export default function Grimoire({ roomId, members, currentUserId, lettersUnlocked = true }: Props) {
  const [bonds, setBonds] = useState<Bond[]>([]);
  const [open, setOpen] = useState(false);
  const [targetId, setTargetId] = useState('');
  const [kind, setKind] = useState<Bond['kind']>('quality');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [letters, setLetters] = useState<Array<{ id: string; toName: string; text: string; createdAt: number; direction: 'received' | 'sent' }>>([]);
  const [letterTargetId, setLetterTargetId] = useState('');
  const [letterText, setLetterText] = useState('');
  const [letterBusy, setLetterBusy] = useState(false);
  const [letterOpen, setLetterOpen] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState(currentUserId);
  const constellationMembers = members.slice(0, 16);
  const nodePositions = constellationMembers.map((member, index) => {
    const angle = -Math.PI / 2 + (index * Math.PI * 2) / Math.max(1, constellationMembers.length);
    return {
      ...member,
      x: 300 + Math.cos(angle) * (constellationMembers.length === 2 ? 150 : 205),
      y: 164 + Math.sin(angle) * (constellationMembers.length === 2 ? 75 : 112),
    };
  });
  const pairLinks = nodePositions.flatMap((first, index) => nodePositions.slice(index + 1).map(second => {
    const pages = bonds.filter(bond =>
      (bond.fromUserId === first.userId && bond.toUserId === second.userId) ||
      (bond.fromUserId === second.userId && bond.toUserId === first.userId)
    );
    return { first, second, pages };
  })).filter(link => link.pages.length > 0);
  const selectedMember = members.find(member => member.userId === selectedUserId) || members.find(member => member.userId === currentUserId);
  const selectedPages = bonds.filter(bond => bond.fromUserId === selectedUserId || bond.toUserId === selectedUserId);

  const load = useCallback(async () => {
    try {
      const response = await api.get('/api/rooms/' + encodeURIComponent(roomId) + '/bonds');
      setBonds(response.data.bonds || []);
      const letterResponse = await api.get('/api/rooms/' + encodeURIComponent(roomId) + '/sealed-letters');
      setLetters(letterResponse.data.letters || []);
    } catch {
      setNotice('Le grimoire est momentanément inaccessible.');
    }
  }, [roomId]);

  useEffect(() => {
    void load();
    const refresh = () => void load();
    window.addEventListener('en-bond-update', refresh);
    window.addEventListener('en-sealed-letter-update', refresh);
    return () => {
      window.removeEventListener('en-bond-update', refresh);
      window.removeEventListener('en-sealed-letter-update', refresh);
    };
  }, [load]);

  async function offerBond(event: React.FormEvent) {
    event.preventDefault();
    if (!targetId || text.trim().length < 3 || busy) return;
    setBusy(true);
    setNotice('');
    try {
      await api.post('/api/rooms/' + encodeURIComponent(roomId) + '/bonds', {
        targetId,
        kind,
        text: text.trim(),
      });
      setText('');
      setOpen(false);
      setNotice('Une nouvelle page vient de s’écrire dans le grimoire. ✦');
      await load();
    } catch {
      setNotice('Impossible de déposer cette page. Réessaie dans un instant.');
    } finally {
      setBusy(false);
    }
  }

  async function sendSealedLetter(event: React.FormEvent) {
    event.preventDefault();
    if (!letterTargetId || letterText.trim().length < 3 || letterBusy) return;
    setLetterBusy(true);
    setNotice('');
    try {
      await api.post('/api/rooms/' + encodeURIComponent(roomId) + '/sealed-letters', {
        targetId: letterTargetId,
        text: letterText.trim(),
      });
      setLetterText('');
      setLetterOpen(false);
      setNotice('Ta lettre a été déposée. Son destinataire la recevra sans connaître ton identité. ✦');
      await load();
    } catch {
      setNotice('La lettre n’a pas pu être scellée. Vérifie le texte et réessaie.');
    } finally {
      setLetterBusy(false);
    }
  }

  const receivedLetters = letters.filter(letter => letter.direction === 'received');
  const sentLetters = letters.filter(letter => letter.direction === 'sent');
  const received = bonds.filter(bond => bond.toUserId === currentUserId).length;
  const sent = bonds.filter(bond => bond.fromUserId === currentUserId).length;

  return (
    <section className="bond-grimoire">
      <div className="bond-grimoire-top">
        <div className="bond-grimoire-seal"><Feather size={22} /></div>
        <div className="bond-grimoire-title">
          <span>CHAPITRE DES AFFINITÉS · {bonds.length} PAGE{bonds.length === 1 ? '' : 'S'}</span>
          <h2>Le grimoire des liens</h2>
          <p>Les petits mots qui disent ce qu’on ne pense pas toujours à dire.</p>
        </div>
        <Sparkles className="bond-grimoire-spark" size={26} />
      </div>

      <div className="bond-constellation">
        <div className="bond-constellation-heading">
          <span>✧ CARTOGRAPHIE DES AFFINITÉS</span>
          <strong>{pairLinks.length} lien{pairLinks.length === 1 ? '' : 's'} tissé{pairLinks.length === 1 ? '' : 's'}</strong>
        </div>
        {members.length === 0 ? <p className="bond-constellation-empty">Les étoiles attendent leurs voyageurs.</p> : (
          <>
            <svg className="bond-constellation-map" viewBox="0 0 600 340" role="img" aria-label="Constellation des liens entre les membres du salon">
              <defs>
                <radialGradient id="bondNebula"><stop offset="0%" stopColor="#a884bb" stopOpacity=".23"/><stop offset="100%" stopColor="#a884bb" stopOpacity="0"/></radialGradient>
                <filter id="bondGlow"><feGaussianBlur stdDeviation="3" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
              </defs>
              <ellipse cx="300" cy="164" rx="245" ry="145" fill="url(#bondNebula)" />
              {[0,1,2].map(ring => <ellipse key={ring} cx="300" cy="164" rx={95 + ring * 66} ry={48 + ring * 38} fill="none" stroke="#cdb4df" strokeOpacity={.10 - ring * .02} strokeDasharray="2 9" />)}
              {Array.from({length:34}, (_, index) => <circle key={index} cx={(index * 83 + 19) % 590 + 5} cy={(index * 47 + 13) % 320 + 8} r={index % 5 === 0 ? 1.8 : 1} fill="#f3d9aa" opacity={index % 3 === 0 ? .8 : .35} />)}
              {pairLinks.map((link, index) => <g key={index}>
                <line x1={link.first.x} y1={link.first.y} x2={link.second.x} y2={link.second.y} stroke={link.pages.length >= 3 ? '#f0c98c' : '#cba9dc'} strokeWidth={Math.min(5, 1.2 + link.pages.length * .8)} strokeOpacity={.35 + Math.min(.5, link.pages.length * .12)} />
                <circle cx={(link.first.x + link.second.x) / 2} cy={(link.first.y + link.second.y) / 2} r={3 + Math.min(4, link.pages.length)} fill="#f0d5a5" filter="url(#bondGlow)" />
              </g>)}
              <g className="bond-constellation-core">
                <circle cx="300" cy="164" r="35" fill="#31233c" stroke="#e2c08e" strokeOpacity=".8"/>
                <circle cx="300" cy="164" r="27" fill="none" stroke="#d6b5e4" strokeOpacity=".45" strokeDasharray="3 4"/>
                <text x="300" y="160" textAnchor="middle" fill="#f4d9a9" fontSize="18">✧</text>
                <text x="300" y="177" textAnchor="middle" fill="#f4e8f1" fontSize="8" letterSpacing="1.5">NOUS</text>
              </g>
              {nodePositions.map((node, index) => {
                const isSelected = node.userId === selectedUserId;
                const isCurrent = node.userId === currentUserId;
                const strength = bonds.filter(bond => bond.fromUserId === node.userId || bond.toUserId === node.userId).length;
                return <g key={node.userId} className="bond-star-node" role="button" tabIndex={0} aria-label={'Voir les liens de ' + node.name} onClick={() => setSelectedUserId(node.userId)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') setSelectedUserId(node.userId); }}>
                  <circle cx={node.x} cy={node.y} r={isSelected ? 29 : 25} fill={isCurrent ? '#d8b77f' : '#59466b'} fillOpacity={isSelected ? 1 : .9} stroke={isSelected ? '#fff0c8' : '#c7a8d8'} strokeWidth={isSelected ? 2.5 : 1.2} filter={isSelected ? 'url(#bondGlow)' : undefined}/>
                  <text x={node.x} y={node.y + 5} textAnchor="middle" fill={isCurrent ? '#302334' : '#fff3e9'} fontSize="15" fontWeight="700">{node.name.slice(0,1).toUpperCase()}</text>
                  {isCurrent && <text x={node.x + 19} y={node.y - 18} fill="#f4d59e" fontSize="12">✦</text>}
                  <text x={node.x} y={node.y + 43} textAnchor="middle" fill="#f1e3f2" fontSize="11" fontWeight={isSelected ? "700" : "500"}>{node.name.length > 13 ? node.name.slice(0,12) + '…' : node.name}</text>
                  <text x={node.x} y={node.y + 56} textAnchor="middle" fill="#d6bce0" fontSize="8">{strength} PAGE{strength === 1 ? '' : 'S'}</text>
                  <title>{node.name} · {strength} page(s) dans le grimoire</title>
                </g>;
              })}
            </svg>
            <div className="bond-constellation-legend"><span><i className="bond-legend-you"/> Toi</span><span><i className="bond-legend-link"/> Lien créé par un mot offert</span><span>Épaisseur = intensité du lien</span></div>
            {selectedMember && <div className="bond-star-detail">
              <div><span>ÉTOILE SÉLECTIONNÉE</span><strong>{selectedMember.name}{selectedMember.userId === currentUserId ? ' · TOI' : ''}</strong></div>
              <p>{selectedPages.length === 0 ? 'Cette étoile attend encore son premier mot.' : selectedPages.length + ' page' + (selectedPages.length > 1 ? 's' : '') + ' relient cette personne au cercle.'}</p>
              {selectedPages.slice(0,3).map(page => <small key={page.id}>{page.fromName} → {page.toName} · {page.kind === 'quality' ? 'qualité' : page.kind === 'memory' ? 'souvenir' : 'merci'}</small>)}
            </div>}
          </>
        )}
      </div>

      <div className="bond-stats">
        <span><Heart size={14} /> {received} mot{received === 1 ? '' : 's'} reçu{received === 1 ? '' : 's'}</span>
        <span><Feather size={14} /> {sent} page{sent === 1 ? '' : 's'} offerte{sent === 1 ? '' : 's'}</span>
      </div>

      <button className="bond-open-button" type="button" onClick={() => setOpen(value => !value)} aria-expanded={open}>
        <span>{open ? 'REFERMER LE GRIMOIRE' : 'ÉCRIRE UNE PAGE À QUELQU’UN'}</span>
        <Send size={15} />
      </button>

      {open && (
        <form className="bond-form" onSubmit={offerBond}>
          <label>
            À qui veux-tu offrir ces mots ?
            <select value={targetId} onChange={event => setTargetId(event.target.value)} required>
              <option value="">Choisir une personne…</option>
              {members.filter(member => member.userId !== currentUserId).map(member => (
                <option value={member.userId} key={member.userId}>{member.name}</option>
              ))}
            </select>
          </label>
          <div className="bond-kind-picker" aria-label="Type de page">
            <button type="button" className={kind === 'quality' ? 'selected' : ''} onClick={() => setKind('quality')}>✧ Qualité</button>
            <button type="button" className={kind === 'memory' ? 'selected' : ''} onClick={() => setKind('memory')}>☾ Souvenir</button>
            <button type="button" className={kind === 'thanks' ? 'selected' : ''} onClick={() => setKind('thanks')}>♡ Merci</button>
          </div>
          <textarea value={text} maxLength={180} onChange={event => setText(event.target.value)} placeholder="Un mot sincère, un détail que tu as remarqué, un souvenir que tu gardes…" />
          <div className="bond-form-foot">
            <small>{text.length}/180 · signé de ton prénom</small>
            <button type="submit" disabled={busy || !targetId || text.trim().length < 3}>{busy ? 'ÉCRITURE…' : 'SCELLER LA PAGE ✦'}</button>
          </div>
        </form>
      )}

      {lettersUnlocked ? <section className="sealed-letter-room" id="feature-letters">
        <div className="sealed-letter-heading">
          <span>✉ CORRESPONDANCE SOUS SCELLÉ</span>
          <h3>Les lettres sans signature</h3>
          <p>Écris à une personne du salon. Elle recevra tes mots, mais jamais ton nom — même après les avoir ouverts.</p>
        </div>
        <div className="sealed-letter-counts">
          <span>✧ {receivedLetters.length} lettre{receivedLetters.length === 1 ? '' : 's'} reçue{receivedLetters.length === 1 ? '' : 's'}</span>
          <span>↗ {sentLetters.length} déposée{sentLetters.length === 1 ? '' : 's'}</span>
        </div>
        <button className="sealed-letter-open" type="button" onClick={() => setLetterOpen(value => !value)} aria-expanded={letterOpen}>
          {letterOpen ? 'REFERMER LA CORRESPONDANCE' : 'ÉCRIRE UNE LETTRE ANONYME'} <Send size={15} />
        </button>
        {letterOpen && <form className="sealed-letter-form" onSubmit={sendSealedLetter}>
          <label>À qui souhaites-tu écrire ?
            <select value={letterTargetId} onChange={event => setLetterTargetId(event.target.value)} required>
              <option value="">Choisir un destinataire…</option>
              {members.filter(member => member.userId !== currentUserId).map(member => <option value={member.userId} key={member.userId}>{member.name}</option>)}
            </select>
          </label>
          <textarea value={letterText} maxLength={500} onChange={event => setLetterText(event.target.value)} placeholder="Un mot que tu n’oserais peut-être pas dire à voix haute…" />
          <div className="sealed-letter-foot"><small>{letterText.length}/500 · ton identité restera secrète</small><button type="submit" disabled={letterBusy || !letterTargetId || letterText.trim().length < 3}>{letterBusy ? 'SCELLEMENT…' : 'SCELLER ET ENVOYER ✦'}</button></div>
        </form>}
        <div className="sealed-letter-list">
          {receivedLetters.length === 0 && <p className="sealed-letter-empty">Aucune lettre ne t’attend pour le moment. Certaines choses prennent leur temps.</p>}
          {receivedLetters.map(letter => <article className="sealed-letter-card received" key={letter.id}><span>✦ UNE LETTRE POUR TOI</span><p>{letter.text}</p><small>Déposée le {new Date(letter.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })} · sans signature</small></article>)}
          {sentLetters.map(letter => <article className="sealed-letter-card sent" key={letter.id}><span>✉ LETTRE DÉPOSÉE</span><p>{letter.text}</p><small>Pour {letter.toName} · ton nom n’apparaît pas chez le destinataire</small></article>)}
        </div>
      </section> : <section className="sealed-letter-locked"><span>✉</span><div><small>CORRESPONDANCE SCELLÉE</small><strong>Les lettres sans signature</strong><p>Cette porte s’ouvrira après quelques moments partagés de plus.</p></div></section>}

      {notice && <p className="bond-notice" role="status">{notice}</p>}

      <div className="bond-pages">
        {bonds.length === 0 ? (
          <div className="bond-empty"><span>✧</span><strong>Les pages sont encore vierges.</strong><p>La première personne qui déposera un mot ouvrira le grimoire.</p></div>
        ) : bonds.map((bond, index) => (
          <article className={'bond-page bond-page-' + (index % 3)} key={bond.id}>
            <div className="bond-page-top"><span>{labels[bond.kind]}</span><span>✦</span></div>
            <p>{bond.text}</p>
            <footer><strong>{bond.fromName}</strong><span>→</span><strong>{bond.toName}</strong></footer>
            <small>{new Date(bond.createdAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}</small>
          </article>
        ))}
      </div>
      <p className="bond-footnote">Ces pages sont visibles par tout le cercle. Les murmures anonymes, eux, gardent leur mystère.</p>
    </section>
  );
}
