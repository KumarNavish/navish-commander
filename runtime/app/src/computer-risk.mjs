/**
 * Which buttons and keys need the owner's word: those that reach other people, cost money, destroy something, give a right or bind the owner.
 * A label is judged as a person reads it: symbols and "yes," in front do not matter, "Save and send" sends, "Nachricht senden" sends, "Order history" does not order.
 * This reads labels. It cannot know what a page does behind a harmless word. test/fixtures/labels.json holds the examples.
 */
export const plain=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/[“”„«»"]/g,'').replace(/[‘’´`]/g,"'").replace(/\s+/g,' ').replace(/(…|\.\.\.|:|\*)+$/,'').trim();
// Verbs that count at the beginning of a label, after "and", or after "to".
const EN='(?:re)?send|reply|forward|post|publish|tweet|share|submit|hand in|turn in|delete|remove|erase|empty|discard|don\'?t save|overwrite|replace|wipe|format disk|clear all|clear history|clear data|factory reset|reset|uninstall|revoke|force push|drop table|terminate|pay|buy|order now|order$|place (?:your |an |the )?order|place bid|bid|purchase|check ?out|subscribe|start (?:your |a )?(?:subscription|free trial|trial|call)|upgrade|renew|book|reserve|rent|donate|transfer|withdraw|top up|accept|agree|i agree|i accept|authori[sz]e|allow|always allow|grant|approve|confirm|sign (?!in\\b|out\\b)|sign$|install|enable remote|invite|merge|squash|deploy|shut ?down|restart|log out \\p{L}+|unsubscribe|deactivate|leave|ban|kick|demote|join$|join (?:meeting|call|now|group|room|with)|ask to join|request access|trust|sign out (?:all|of all|devices?|other|this)|log out (?:all|of all|devices?|other|everywhere)|block (?:user|contact|sender|this)|report$|report (?:user|spam|abuse|this|as|content|message|a|to)|decline invitation|vote|apply now|enrol|register|create (?:an |your |my )?account|call$|call now|move to (?:trash|bin|the bin)|make (?:a )?payment|complete (?:the |your |my )?(?:order|purchase|payment|booking|checkout)|finish (?:the |your |my )?(?:order|purchase|payment|booking)|close (?:my |your |the )?account|cancel (?:my |your |the )?(?:subscription|order|booking|membership|plan|account|reservation|contract)';
const DE='senden|absenden|abschicken|versenden|verschicken|antworten|weiterleiten|veröffentlichen|posten|löschen|entfernen|verwerfen|nicht (?:sichern|speichern)|leeren|ersetzen|überschreiben|zurücksetzen|bezahlen|zahlen|kaufen|bestellen|zur kasse|überweisen|buchen|reservieren|abonnieren|akzeptieren|zustimmen|einverstanden|erlauben|zulassen|genehmigen|freigeben|bestätigen|unterschreiben|unterzeichnen|einladen|teilen|kündigen|stornieren|installieren|registrieren|deinstallieren|neu starten|ausschalten|spenden|in den papierkorb|ich stimme zu|beitreten|austreten|verlassen|annehmen|anrufen|anruf|widerrufen|übertragen|abbestellen|deabonnieren|konto erstellen|konto (?:deaktivieren|schließen|schliessen)|sperren|zurück setzen|bestätigen sie|bestätige';
const FR='envoyer|répondre|transférer|publier|partager|supprimer|effacer|payer|acheter|commander|passer (?:la |ma )?commande|valider (?:la |ma |le |mon )?(?:commande|paiement|panier)|réserver|s\'abonner|accepter|j\'accepte|tout accepter|autoriser|approuver|confirmer|signer|vider|ne pas enregistrer|résilier|inviter|installer|s\'inscrire|remplacer|écraser|appeler|appel|réinitialiser|révoquer|soumettre|se désinscrire|se désabonner|créer (?:un |mon )?compte|désactiver (?:le |mon |l\'|un )?(?:compte|utilisateur)|fermer (?:le |mon )?compte|quitter (?:le |la )?(?:groupe|salon|espace|réunion)|confirmez|mettre à niveau|rejoindre|renvoyer|retirer|bloquer|bannir';
const IT='(?:re)?invia(?:re)?|rispondi|inoltra|pubblica|condividi|elimina|cancella|rimuovi|paga|acquista|compra|ordina(?! per)|prenota|abbonati|accetta|accetto|autorizza|consenti|approva|conferma|firma|svuota|non salvare|invita|installa|iscriviti|sostituisci|disdici|chiama|registrati|ripristina|reimposta|reinizializza|revoca|trasferisci|disiscriviti|crea (?:un )?account|disattiva (?:l\'|il )?(?:utente|account|profilo)|chiudi (?:l\'|il )?account|esci dal|lascia|abbandona|unisciti|partecipa|blocca|rinvia|caccia|bandisci';
const END='(?![\\p{L}\\p{N}])',FIRST=new RegExp(`^(?:${EN}|${DE}|${FR}|${IT})(?:${END}|(?<=[ .]))`,'u');
// "Save and send", "Continue to pay", "Speichern und senden", "Bestellung abschicken": the verb comes later.
const LATER=new RegExp(`(?:^| )(?:and|&|\\+|then|or|to|und|dann|zu|et|puis|e|poi) (?:${EN}|${DE}|${FR}|${IT})(?:${END}|(?<=[ .]))`,'u'),LAST=new RegExp(` (?:${DE})$`,'u');
const LEAD=/^(?:(?:force|tout|tutto|yes|yeah|ok|okay|sure|ja|oui|sì|si|now|just|please|bitte|jetzt|proceed|continue|permanently|definitely|alle|allen|alles|ich möchte|je veux|zahlungspflichtig|kostenpflichtig|endgültig|dauerhaft)(?=[\s,;.!–-])[\s,;.!–-]*|(?:i want to|click to|tap to|press to|proceed to|continue to)\s+)/u;
// Words that look like one of the verbs but name a place, a list, a setting or a harmless tidy-up.
const HARMLESS=/^(?:(?:order|sort|group) by\b|post(?: ?office| ?code|al)\b|book(?:marks?|s\b| details| club)|share price|report(?:s| builder| overview)|sign (?:in|out)\b|transfer(?:s| history)|call (?:history|log)|format$|remind)|(?:^|\s)(?:zoom|filters?|search|sort(?:ing)?|view|layout|selection|columns?|suche|ansicht|auswahl|sortierung|highlights?|formatting|formatierung|recherche|ricerca|filtri|filtres?)(?: (?:zurücksetzen|entfernen|löschen|leeren))?$|\b(?:history|overview|settings|preferences|details|options|policy|conditions|verlauf|übersicht|einstellungen)$/u;
const DESTROY=/\b(?:clear|delete|erase|empty|remove)\b.*\b(?:history|all settings)$|^reset all\b|^sign out (?:of )?(?:all|devices?|other|this)/u;
export function verb(label){
  let t=plain(label).replace(/^[^\p{L}\p{N}]+/u,'').replace(/[^\p{L}\p{N})]+$/u,'');const whole=t;
  for(let k=0;k<4;k++){const u=t.replace(LEAD,'');if(u===t||!u)break;t=u;}
  if(!t)return false;
  if(HARMLESS.test(t)&&!DESTROY.test(t))return false;
  return FIRST.test(t)||FIRST.test(whole)||t.length<60&&(LATER.test(t)||LAST.test(t));
}
const PRESSED=new Set(['button','link','menu item','image','text','menu button','tab','row']);
const BINDING=/\b(?:agree|accept|authori[sz]e|consent|terms|i (?:have read|confirm|certify)|akzeptiere|stimme .*zu|einverstanden|agb|bestätige|j'accepte|accetto|remote access)\b/u;
const YES=/^(?:ok|okay|yes|ja|oui|sì|si|continue|weiter|continuer|continua|proceed|fortfahren|do it|got it|i understand|verstanden|sure|done|fertig)$/u;
const GRAVE=/\b(?:delet\w*|remov\w*|eras\w*|permanent\w*|can(?:'|no)?t be undone|cannot be undone|irreversib\w*|discard\w*|lose (?:your|all|any|unsaved)|overwrit\w*|send|pay|purchase|charge[ds]?|subscri\w*|unsubscri\w*|cancel your|terminate|reset|uninstall|publish|share|transfer|grant|allow|authori[sz]e)\b|(?:gelöscht|löschen|entfern(?:t|en)|verworfen|verwerfen|verloren|unwiderruflich|rückgängig|überschr(?:eiben|ieben)|senden|gesendet|bezahl\w*|zahlung\w*|kaufen|kündig\w*|veröffentlich\w*|erlauben|zulassen|supprim\w*|envoy\w*|payer|irréversible|définitiv\w*|elimin\w*|inviare|pagare|irreversibile)/u;
/** context: the texts of the dialog around the button. "OK" is harmless, but not below "Delete 5 files?". */
export function risky(name,kind='button',context=[]){
  if(kind==='checkbox'||kind==='radio')return BINDING.test(plain(name));
  if(!PRESSED.has(kind))return false;
  if((kind==='row'||kind==='tab'||kind==='text')&&plain(name).length>40)return false;
  return verb(name)||(YES.test(plain(name))&&context.some(c=>GRAVE.test(plain(c))));
}
/** Programs in which Return sends a message. */
const CHAT=/^(com\.apple\.(mobilesms|ichat)|com\.tinyspeck|com\.microsoft\.teams|net\.whatsapp|desktop\.whatsapp|org\.telegram|ru\.keepcoder|org\.whispersystems|com\.hnc\.discord|us\.zoom|com\.skype|ch\.threema|com\.facebook|im\.riot|com\.linkedin)/i;
export const isChat=bundle=>CHAT.test(bundle??'');
const SEEK=/search|find|filter|address|url|go to|jump|suche|such|finden|adresse|gehe zu|recherche|chercher|cerca|trova|command palette/i;
/** Why a bare key needs the owner's word, or null. f: what has the keyboard ({role, sub, name, web}); a text area takes Return as a new line unless it is a chat or a page. */
export function riskyKey(key,mods,f,bundle){
  const role=f?.role??'',text=['AXTextField','AXTextArea','AXComboBox'].includes(role),web=!!f?.web,plainKey=!mods.length||mods.length===1&&mods[0]==='shift';
  if(!plainKey)return mods.includes('cmd')&&/^(return|enter|delete|backspace)$/.test(key)||mods.includes('ctrl')&&/^(return|enter)$/.test(key)?'often sends or deletes':null;
  if(key==='return'||key==='enter'){
    if(mods.includes('shift')&&text)return null;
    if(!role)return 'goes to a field that a program in the background does not name';
    if(SEEK.test(f?.name??'')||f?.sub==='AXSearchField')return null;
    if(role==='AXTextArea'||web&&!text&&!/Button|Link|CheckBox|MenuItem/.test(role))return web||isChat(bundle)?'sends the text in many programs. For a new line use type with "\\n"; to send, name the button':null;
    return !text&&isChat(bundle)?'sends the text in this program':null;
  }
  if(/^(delete|backspace|forwarddelete)$/.test(key))return text||!role?null:'deletes what is selected';
  return null;
}
