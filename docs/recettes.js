// Les ingrédients de base des plats courants (sans sel, poivre, huile ni eau). Une ligne : « mots du plat : ingrédients ».
// Un plat est reconnu quand tous ses mots sont dans le nom du repas ; le plus précis l'emporte.
const LINES = `
gratin dauphinois: Pommes de terre, Crème, Lait, Ail, Fromage râpé
gratin courgettes: Courgettes, Crème, Œufs, Fromage râpé
gratin pâtes: Pâtes, Crème, Jambon, Fromage râpé
gratin chou-fleur: Chou-fleur, Lait, Beurre, Farine, Fromage râpé
gratin: Pommes de terre, Crème, Fromage râpé
tartiflette: Pommes de terre, Reblochon, Lardons, Oignons, Crème
raclette: Fromage à raclette, Pommes de terre, Charcuterie, Cornichons
fondue savoyarde: Fromage à fondue, Vin blanc, Pain, Ail
fondue: Fromage à fondue, Vin blanc, Pain, Ail
hachis parmentier: Viande hachée, Pommes de terre, Lait, Oignons, Fromage râpé
parmentier: Viande hachée, Pommes de terre, Lait, Oignons, Fromage râpé
purée jambon: Pommes de terre, Lait, Beurre, Jambon
purée: Pommes de terre, Lait, Beurre
frites: Pommes de terre
pommes terre: Pommes de terre
lasagnes légumes: Plaques à lasagnes, Courgettes, Aubergines, Sauce tomate, Lait, Beurre, Farine, Fromage râpé
lasagnes épinards: Plaques à lasagnes, Épinards, Ricotta, Fromage râpé
lasagnes: Plaques à lasagnes, Viande hachée, Sauce tomate, Oignons, Lait, Beurre, Farine, Fromage râpé
bolognaise: Pâtes, Viande hachée, Sauce tomate, Oignons, Carottes, Parmesan
bolo: Pâtes, Viande hachée, Sauce tomate, Oignons, Carottes, Parmesan
carbonara: Pâtes, Lardons, Œufs, Parmesan
pâtes pesto: Pâtes, Pesto, Parmesan
pâtes thon: Pâtes, Thon, Sauce tomate, Oignons
pâtes saumon: Pâtes, Saumon, Crème, Citron
pâtes champignons: Pâtes, Champignons, Crème, Parmesan
pâtes tomate: Pâtes, Sauce tomate, Parmesan
pâtes jambon: Pâtes, Jambon, Crème, Fromage râpé
pâtes: Pâtes, Sauce tomate, Parmesan
spaghetti: Spaghettis, Sauce tomate, Parmesan
coquillettes: Coquillettes, Jambon, Beurre, Fromage râpé
gnocchi: Gnocchis, Sauce tomate, Mozzarella, Parmesan
ravioli: Raviolis, Crème, Parmesan
tortellini: Tortellinis, Crème, Parmesan
risotto champignons: Riz à risotto, Champignons, Oignons, Bouillon, Vin blanc, Parmesan
risotto: Riz à risotto, Oignons, Bouillon, Vin blanc, Parmesan
riz cantonais: Riz, Œufs, Petits pois, Jambon, Sauce soja
riz: Riz
paella: Riz, Poulet, Crevettes, Moules, Chorizo, Poivrons, Petits pois
croque-monsieur: Pain de mie, Jambon, Fromage à croque, Beurre
croque: Pain de mie, Jambon, Fromage à croque, Beurre
sandwich: Pain, Jambon, Beurre, Salade
panini: Pain à panini, Mozzarella, Jambon, Tomates
wrap: Tortillas, Poulet, Salade, Tomates, Fromage frais
burger: Pains à burger, Steaks hachés, Cheddar, Salade, Tomates, Oignons
hot dog: Pains à hot dog, Saucisses, Moutarde, Ketchup
kebab: Pain pita, Viande à kebab, Salade, Tomates, Oignons, Sauce blanche
tacos: Tortillas, Viande hachée, Cheddar, Salade, Tomates, Maïs
fajitas: Tortillas, Poulet, Poivrons, Oignons, Épices mexicaines, Crème
burrito: Tortillas, Viande hachée, Haricots rouges, Riz, Cheddar
quesadilla: Tortillas, Cheddar, Poulet, Poivrons
chili carne: Viande hachée, Haricots rouges, Sauce tomate, Oignons, Riz, Épices mexicaines
chili: Haricots rouges, Sauce tomate, Oignons, Riz, Épices mexicaines
guacamole: Avocats, Citron, Oignons, Tomates
pizza: Pâte à pizza, Sauce tomate, Mozzarella, Jambon, Champignons
calzone: Pâte à pizza, Sauce tomate, Mozzarella, Jambon, Œufs
flammekueche: Pâte à flammekueche, Crème, Lardons, Oignons
flammenkuche: Pâte à flammekueche, Crème, Lardons, Oignons
quiche lorraine: Pâte brisée, Lardons, Œufs, Crème, Fromage râpé
quiche poireaux: Pâte brisée, Poireaux, Œufs, Crème, Fromage râpé
quiche saumon: Pâte brisée, Saumon, Œufs, Crème, Épinards
quiche: Pâte brisée, Œufs, Crème, Lardons, Fromage râpé
tarte tomate: Pâte brisée, Tomates, Moutarde, Fromage râpé
tarte poireaux: Pâte brisée, Poireaux, Œufs, Crème
tarte oignons: Pâte brisée, Oignons, Œufs, Crème
tarte thon: Pâte brisée, Thon, Tomates, Œufs, Crème
tarte courgettes: Pâte brisée, Courgettes, Fromage de chèvre, Œufs, Crème
tarte flambée: Pâte à flammekueche, Crème, Lardons, Oignons
tarte: Pâte brisée, Œufs, Crème
cake salé: Farine, Œufs, Lait, Levure, Jambon, Olives, Fromage râpé
omelette champignons: Œufs, Champignons, Beurre
omelette: Œufs, Beurre, Fromage râpé
œufs: Œufs
crêpes: Farine, Œufs, Lait, Beurre
galettes: Galettes de sarrasin, Jambon, Œufs, Fromage râpé
gaufres: Farine, Œufs, Lait, Beurre, Levure
pain perdu: Pain, Œufs, Lait, Sucre
soupe oignons: Oignons, Bouillon, Pain, Fromage râpé
soupe potiron: Potiron, Pommes de terre, Oignons, Crème
soupe courge: Courge, Pommes de terre, Oignons, Crème
soupe potimarron: Potimarron, Oignons, Crème
soupe butternut: Butternut, Oignons, Crème
soupe tomate: Tomates, Oignons, Bouillon, Crème
soupe lentilles: Lentilles corail, Carottes, Oignons, Lait de coco
soupe carottes: Carottes, Pommes de terre, Oignons, Crème
soupe poireaux: Poireaux, Pommes de terre, Crème
soupe: Poireaux, Carottes, Pommes de terre, Oignons
velouté: Courgettes, Pommes de terre, Oignons, Crème
gaspacho: Tomates, Concombre, Poivrons, Ail, Pain
ramen: Nouilles, Bouillon, Œufs, Champignons, Porc
nouilles: Nouilles, Légumes à wok, Sauce soja, Œufs
wok: Nouilles, Légumes à wok, Poulet, Sauce soja
pad thaï: Nouilles de riz, Crevettes, Œufs, Cacahuètes, Sauce soja, Citron vert
bo bun: Vermicelles de riz, Bœuf, Nems, Salade, Carottes, Menthe
nems: Nems, Salade, Menthe
sushi: Riz à sushi, Saumon, Avocats, Feuilles de nori, Sauce soja
maki: Riz à sushi, Saumon, Avocats, Feuilles de nori, Sauce soja
poke bowl: Riz, Saumon, Avocats, Concombre, Edamames, Sauce soja
poké: Riz, Saumon, Avocats, Concombre, Edamames, Sauce soja
buddha bowl: Quinoa, Avocats, Pois chiches, Carottes, Salade
curry poulet: Poulet, Lait de coco, Curry, Oignons, Riz
curry lentilles: Lentilles corail, Lait de coco, Curry, Oignons, Riz
curry légumes: Courgettes, Carottes, Pois chiches, Lait de coco, Curry, Riz
curry crevettes: Crevettes, Lait de coco, Curry, Oignons, Riz
curry: Poulet, Lait de coco, Curry, Oignons, Riz
tikka masala: Poulet, Yaourt, Sauce tomate, Épices tikka, Oignons, Riz
butter chicken: Poulet, Yaourt, Sauce tomate, Crème, Épices indiennes, Riz
dahl: Lentilles corail, Lait de coco, Curry, Oignons, Riz
dal: Lentilles corail, Lait de coco, Curry, Oignons, Riz
couscous: Semoule, Poulet, Merguez, Carottes, Courgettes, Navets, Pois chiches
tajine: Poulet, Carottes, Citrons confits, Olives, Oignons, Semoule
falafel: Falafels, Pain pita, Salade, Tomates, Sauce blanche
houmous: Pois chiches, Tahini, Citron, Ail
taboulé: Semoule, Tomates, Concombre, Menthe, Citron
poulet rôti: Poulet, Pommes de terre, Ail
poulet basquaise: Poulet, Poivrons, Tomates, Oignons, Riz
poulet coco: Poulet, Lait de coco, Oignons, Riz
poulet: Poulet
coq vin: Coq, Vin rouge, Lardons, Champignons, Carottes, Oignons
blanquette: Veau, Carottes, Champignons, Oignons, Crème, Riz
bourguignon: Bœuf, Vin rouge, Carottes, Oignons, Lardons, Champignons
pot-au-feu: Bœuf, Carottes, Poireaux, Navets, Pommes de terre, Oignons
pot feu: Bœuf, Carottes, Poireaux, Navets, Pommes de terre, Oignons
osso bucco: Jarret de veau, Tomates, Carottes, Oignons, Vin blanc
choucroute: Choucroute, Saucisses, Lard, Pommes de terre
cassoulet: Haricots blancs, Saucisses, Confit de canard, Sauce tomate
petit salé: Petit salé, Lentilles, Carottes, Oignons
saucisse lentilles: Saucisses, Lentilles, Carottes, Oignons
saucisse: Saucisses
lentilles: Lentilles, Carottes, Oignons
steak: Steaks
steak frites: Steaks, Pommes de terre
rôti porc: Rôti de porc, Pommes de terre, Oignons, Moutarde
rôti: Rôti, Pommes de terre, Oignons
côtelettes: Côtelettes, Haricots verts
côtes porc: Côtes de porc, Moutarde
filet mignon: Filet mignon, Moutarde, Crème, Champignons
magret: Magret de canard, Miel, Pommes de terre
escalope: Escalopes, Crème, Champignons
boulettes: Viande hachée, Œufs, Chapelure, Sauce tomate
cordon bleu: Cordons bleus
nuggets: Nuggets
barbecue: Merguez, Chipolatas, Salade, Pain
brochettes: Viande à brochettes, Poivrons, Oignons
saumon: Saumon, Citron, Riz
poisson pané: Poisson pané, Citron
poisson: Poisson, Citron, Riz
cabillaud: Cabillaud, Citron, Pommes de terre
crevettes: Crevettes, Ail, Citron
moules frites: Moules, Vin blanc, Échalotes, Pommes de terre
moules: Moules, Vin blanc, Échalotes
brandade: Morue, Pommes de terre, Lait, Ail
ratatouille: Courgettes, Aubergines, Poivrons, Tomates, Oignons
moussaka: Aubergines, Viande hachée, Sauce tomate, Lait, Beurre, Farine
tomates farcies: Tomates, Chair à saucisse, Riz, Oignons
courgettes farcies: Courgettes, Chair à saucisse, Riz, Oignons
poivrons farcis: Poivrons, Viande hachée, Riz, Oignons
endives jambon: Endives, Jambon, Lait, Beurre, Farine, Fromage râpé
haricots verts: Haricots verts
épinards: Épinards, Crème
quinoa: Quinoa
salade césar: Salade, Poulet, Parmesan, Croûtons, Sauce césar
salade niçoise: Salade, Thon, Œufs, Tomates, Haricots verts, Olives
salade grecque: Tomates, Concombre, Feta, Olives, Oignons
salade chèvre: Salade, Fromage de chèvre, Pain, Miel
salade pâtes: Pâtes, Tomates, Mozzarella, Olives
salade riz: Riz, Thon, Maïs, Tomates, Œufs
salade: Salade, Tomates, Vinaigrette
tomates mozzarella: Tomates, Mozzarella, Basilic
camembert: Camembert, Pain, Pommes de terre
apéro dînatoire: Pain, Charcuterie, Fromage, Tomates cerises, Houmous
apéro: Pain, Charcuterie, Fromage, Tomates cerises, Houmous
planche: Pain, Charcuterie, Fromage, Cornichons
`;

const plain = (text) => String(text).toLowerCase().replace(/œ/g, 'oe').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const SMALL = new Set(['a', 'au', 'aux', 'de', 'du', 'des', 'd', 'la', 'le', 'les', 'l', 'et', 'en', 'the']);
// Mots sans accents, sans pluriel et sans petits mots.
const wordsOf = (text) => plain(text).split(/[^a-z0-9]+/).filter((w) => w && !SMALL.has(w)).map((w) => (w.length > 3 ? w.replace(/[sx]$/, '') : w));
// Deux écritures d'un même ingrédient ont la même clé : « Œufs », « oeuf ».
export const itemKey = (name) => wordsOf(name).join(' ') || plain(name).trim();

const RECIPES = LINES.trim().split('\n').map((line) => {
  const [dish, items] = line.split(': ');
  return { words: wordsOf(dish), items: items.split(', ') };
});
function find(text) {
  const words = new Set(wordsOf(text));
  if (words.has('reste')) return []; // des restes : rien à acheter
  let best = null;
  for (const r of RECIPES) if (r.words.every((w) => words.has(w)) && r.words.length > (best?.words.length ?? 0)) best = r;
  return best?.items ?? [];
}
// « Omelette, salade » : les ingrédients des deux.
export function basics(text) {
  const parts = String(text).split(/,|\+|&|\/| et /i);
  const all = parts.flatMap(find);
  const items = all.length ? all : find(text);
  return [...new Map(items.map((x) => [itemKey(x), x])).values()];
}
