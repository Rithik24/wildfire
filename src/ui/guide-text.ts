// Words of the newcomer tour: what each part is, and what it is good for.

import type { Lang } from "../i18n";

export type StepId =
  | "earth"
  | "week"
  | "map"
  | "time"
  | "events"
  | "now"
  | "charts"
  | "layers"
  | "weather"
  | "forecast"
  | "drones"
  | "camera"
  | "response"
  | "compare"
  | "fires"
  | "share"
  | "end";

type Words = { title: string; body: string; use: string };

export const GUIDE: Record<Lang, Record<StepId, Words>> = {
  en: {
    earth: {
      title: "Every fire on Earth",
      body: "Each glowing point is heat seen by three weather satellites over the last few days. The panel counts them by continent and lists the largest.",
      use: "See where the planet is burning, and whether this week is busier than the last.",
    },
    week: {
      title: "Replay the week",
      body: "Press play and the days pass in seconds: fires kindle, flare and fade. The dark half is real night, and the pale lights are cities. Ringed pins open a fire in 3D.",
      use: "Catch new outbreaks, and tell short farm burns from fires that keep going through the night.",
    },
    map: {
      title: "One fire, in 3D",
      body: "This is a real fire on real terrain. White and yellow burns now, red burned in the last hours, black is burnt ground. Flames stand where the front is advancing. {move}",
      use: "Read the shape of a fire: where the head is running, which flanks are quiet, how the hills steer it.",
    },
    time: {
      title: "The timeline",
      body: "{play} Choose how fast: from half an hour to a full day per second. Coloured dots are key events, shaded bands are nights.",
      use: "Find the hours when the fire ran, then step back and see what changed just before.",
    },
    events: {
      title: "Key events",
      body: "The moments that mattered, found in the data: first detection, biggest run, peak power, runs at night. Click one to jump to it.",
      use: "Get the story of a fire in a minute.",
    },
    now: {
      title: "The fire at this moment",
      body: "Size, growth, power and carbon released at the time on the timeline. The coloured tag beside a number says where it comes from:",
      use: "Know which numbers were measured and which were worked out, before you quote them.",
    },
    charts: {
      title: "The whole fire as curves",
      body: "Burned area, hourly growth and fire power. Hover to read a value, click to jump to that time. The three dots save the data as a CSV file.",
      use: "Compare the worst day with the quiet ones, or take the numbers into your own work.",
    },
    layers: {
      title: "Layers",
      body: "Turn each source on or off, and drag its slider to fade it: satellite images, burn severity, daily perimeters, land cover, smoke, wind.",
      use: "Ask one question at a time. Burn severity, for example, shows where the fire hit hardest.",
    },
    weather: {
      title: "Wind and fire weather",
      body: "Hourly readings from the nearest airport, plus the Fosberg index, which turns heat, dryness and wind into one number from 0 to 100.",
      use: "See why the fire ran when it did. Big runs often line up with hot, dry, windy hours.",
    },
    forecast: {
      title: "Where could it go next?",
      body: "A spread model starts at the fire's edge and uses slope, vegetation and wind to draw the next hours. Because the fire already happened, the model is then scored against the truth.",
      use: "Learn how spread forecasts work and where they fail. It is for study, never for deciding whether to leave.",
    },
    drones: {
      title: "Drones on the hot spots",
      body: "Six simulated drones share out the strongest hot spots after each satellite pass. The list shows battery, height and target. The hot spots are real.",
      use: "Practise the choices a drone team makes: what to watch first, and who to swap in as batteries run down.",
    },
    camera: {
      title: "What the drone sees",
      body: "This picture is drawn from the real terrain and burn data. EO is an ordinary camera. IR, WH and BH show heat, and heat shines through smoke.",
      use: "See why crews fly infrared: it finds the fire's edge through smoke, and embers inside burnt ground.",
    },
    response: {
      title: "The response",
      body: "Tankers, helicopters, engines, dozers and crews at work: who is flying, what was dropped, how much line is built. The units are simulated; the air base, the front and the daylight are real.",
      use: "Get a feel for timing. Aircraft stop at night, reloading takes time, and the fire does not wait.",
    },
    compare: {
      title: "Before and after",
      body: "Slide between satellite images from before and after the fire. The Analysis menu also has burn severity, arrival times and a side-by-side of every fire.",
      use: "See what was lost, and what the fire passed by.",
    },
    fires: {
      title: "More fires, including today's",
      body: "Click the name to switch. There are documented fires from around the world, and some of the largest burning right now, rebuilt every three hours.",
      use: "Follow a fire that is in the news, or set it beside one from the past.",
    },
    share: {
      title: "Take it with you",
      body: "Copy a link that opens exactly this view, save a picture, record a timelapse video, or download the data.",
      use: "Put a fire into a lesson, a report or a briefing.",
    },
    end: {
      title: "You're ready",
      body: "{keys} explains the methods, the sources and their limits. This tour stays under the Tour button.",
      use: "Emberline is for learning and analysis. In an emergency, follow your local authorities.",
    },
  },
  pt: {
    earth: {
      title: "Todos os incêndios da Terra",
      body: "Cada ponto brilhante é calor visto por três satélites meteorológicos nos últimos dias. O painel conta os pontos por continente e lista os maiores incêndios.",
      use: "Ver onde o planeta está queimando e se esta semana está mais intensa que a anterior.",
    },
    week: {
      title: "Reveja a semana",
      body: "Aperte play e os dias passam em segundos: os fogos surgem, crescem e se apagam. A metade escura é a noite real, e as luzes claras são cidades. Os pinos com anel abrem um incêndio em 3D.",
      use: "Notar novos focos e separar queimadas curtas de incêndios que seguem noite adentro.",
    },
    map: {
      title: "Um incêndio, em 3D",
      body: "Este é um incêndio real sobre relevo real. Branco e amarelo queima agora, vermelho queimou nas últimas horas, preto é área queimada. As chamas ficam onde a frente avança. {move}",
      use: "Ler a forma do fogo: para onde a cabeça corre, quais flancos estão quietos, como o relevo o conduz.",
    },
    time: {
      title: "A linha do tempo",
      body: "{play} Escolha a velocidade: de meia hora a um dia inteiro por segundo. Os pontos coloridos são eventos, as faixas sombreadas são noites.",
      use: "Encontrar as horas em que o fogo correu e voltar um pouco para ver o que mudou antes.",
    },
    events: {
      title: "Eventos-chave",
      body: "Os momentos que importaram, achados nos dados: primeira detecção, maior avanço, pico de potência, avanços à noite. Clique em um para ir até ele.",
      use: "Conhecer a história de um incêndio em um minuto.",
    },
    now: {
      title: "O fogo neste instante",
      body: "Tamanho, crescimento, potência e carbono liberado na hora marcada na linha do tempo. A etiqueta colorida ao lado de cada número diz de onde ele vem:",
      use: "Saber quais números foram medidos e quais foram calculados, antes de citá-los.",
    },
    charts: {
      title: "O incêndio inteiro em curvas",
      body: "Área queimada, crescimento por hora e potência do fogo. Passe o cursor para ler um valor, clique para ir àquela hora. Os três pontos salvam os dados em CSV.",
      use: "Comparar o pior dia com os dias calmos ou levar os números para o seu trabalho.",
    },
    layers: {
      title: "Camadas",
      body: "Ligue ou desligue cada fonte e use o controle para esmaecê-la: imagens de satélite, severidade, perímetros diários, cobertura do solo, fumaça, vento.",
      use: "Fazer uma pergunta por vez. A severidade, por exemplo, mostra onde o fogo foi mais forte.",
    },
    weather: {
      title: "Vento e tempo de fogo",
      body: "Leituras horárias do aeroporto mais próximo e o índice de Fosberg, que resume calor, secura e vento em um número de 0 a 100.",
      use: "Entender por que o fogo correu quando correu. Grandes avanços costumam coincidir com horas quentes, secas e ventosas.",
    },
    forecast: {
      title: "Para onde ele pode ir?",
      body: "Um modelo de propagação parte da borda do fogo e usa relevo, vegetação e vento para desenhar as próximas horas. Como o incêndio já aconteceu, o modelo é depois comparado com o que ocorreu de fato.",
      use: "Aprender como funcionam as previsões e onde elas falham. É para estudo, nunca para decidir se deve sair de casa.",
    },
    drones: {
      title: "Drones sobre os focos",
      body: "Seis drones simulados dividem os focos mais fortes a cada passagem de satélite. A lista mostra bateria, altura e alvo. Os focos são reais.",
      use: "Praticar as escolhas de uma equipe de drones: o que vigiar primeiro e quem substituir quando a bateria acaba.",
    },
    camera: {
      title: "O que o drone vê",
      body: "Esta imagem é gerada com o relevo e os dados reais da queima. EO é uma câmera comum. IR, WH e BH mostram calor, e o calor atravessa a fumaça.",
      use: "Ver por que as equipes usam infravermelho: ele acha a borda do fogo através da fumaça e as brasas dentro da área queimada.",
    },
    response: {
      title: "O combate",
      body: "Aviões, helicópteros, caminhões, tratores e brigadas em ação: quem está voando, o que foi lançado, quanta linha foi aberta. As unidades são simuladas; a base aérea, a frente e a luz do dia são reais.",
      use: "Ter noção dos tempos. Aeronaves param à noite, reabastecer demora, e o fogo não espera.",
    },
    compare: {
      title: "Antes e depois",
      body: "Deslize entre imagens de satélite de antes e depois do fogo. O menu Análise também traz severidade, hora de chegada e a comparação de todos os incêndios.",
      use: "Ver o que se perdeu e o que o fogo poupou.",
    },
    fires: {
      title: "Mais incêndios, inclusive os de hoje",
      body: "Clique no nome para trocar. Há incêndios documentados de várias partes do mundo e alguns dos maiores que queimam agora, refeitos a cada três horas.",
      use: "Acompanhar um incêndio que está nas notícias ou colocá-lo ao lado de um do passado.",
    },
    share: {
      title: "Leve com você",
      body: "Copie um link que abre exatamente esta vista, salve uma imagem, grave um vídeo timelapse ou baixe os dados.",
      use: "Usar um incêndio em uma aula, um relatório ou uma apresentação.",
    },
    end: {
      title: "Tudo pronto",
      body: "{keys} explica os métodos, as fontes e seus limites. Este tour continua no botão Tour.",
      use: "O Emberline serve para aprender e analisar. Em uma emergência, siga as autoridades locais.",
    },
  },
  es: {
    earth: {
      title: "Todos los incendios de la Tierra",
      body: "Cada punto brillante es calor visto por tres satélites meteorológicos en los últimos días. El panel los cuenta por continente y enumera los incendios más grandes.",
      use: "Ver dónde arde el planeta y si esta semana es más intensa que la anterior.",
    },
    week: {
      title: "Repase la semana",
      body: "Pulse reproducir y los días pasan en segundos: los fuegos nacen, crecen y se apagan. La mitad oscura es la noche real, y las luces pálidas son ciudades. Los marcadores con anillo abren un incendio en 3D.",
      use: "Detectar focos nuevos y distinguir las quemas agrícolas breves de los incendios que siguen toda la noche.",
    },
    map: {
      title: "Un incendio, en 3D",
      body: "Este es un incendio real sobre terreno real. Blanco y amarillo arde ahora, rojo ardió en las últimas horas, negro es suelo quemado. Las llamas están donde avanza el frente. {move}",
      use: "Leer la forma del fuego: hacia dónde corre la cabeza, qué flancos están tranquilos, cómo lo guía el relieve.",
    },
    time: {
      title: "La línea de tiempo",
      body: "{play} Elija la velocidad: de media hora a un día entero por segundo. Los puntos de color son eventos, las franjas sombreadas son noches.",
      use: "Encontrar las horas en que el fuego corrió y retroceder un poco para ver qué cambió antes.",
    },
    events: {
      title: "Eventos clave",
      body: "Los momentos que importaron, hallados en los datos: primera detección, mayor avance, pico de potencia, avances nocturnos. Haga clic en uno para ir a él.",
      use: "Conocer la historia de un incendio en un minuto.",
    },
    now: {
      title: "El fuego en este instante",
      body: "Tamaño, crecimiento, potencia y carbono liberado a la hora marcada en la línea de tiempo. La etiqueta de color junto a cada número dice de dónde viene:",
      use: "Saber qué números se midieron y cuáles se calcularon, antes de citarlos.",
    },
    charts: {
      title: "Todo el incendio en curvas",
      body: "Área quemada, crecimiento por hora y potencia del fuego. Pase el cursor para leer un valor, haga clic para ir a esa hora. Los tres puntos guardan los datos en CSV.",
      use: "Comparar el peor día con los tranquilos o llevar los números a su propio trabajo.",
    },
    layers: {
      title: "Capas",
      body: "Active o desactive cada fuente y use su control para atenuarla: imágenes de satélite, severidad, perímetros diarios, cobertura del suelo, humo, viento.",
      use: "Hacer una pregunta a la vez. La severidad, por ejemplo, muestra dónde golpeó más el fuego.",
    },
    weather: {
      title: "Viento y tiempo de incendios",
      body: "Lecturas horarias del aeropuerto más cercano y el índice de Fosberg, que resume calor, sequedad y viento en un número de 0 a 100.",
      use: "Entender por qué el fuego corrió cuando corrió. Los grandes avances suelen coincidir con horas cálidas, secas y ventosas.",
    },
    forecast: {
      title: "¿Hacia dónde podría ir?",
      body: "Un modelo de propagación parte del borde del fuego y usa pendiente, vegetación y viento para dibujar las próximas horas. Como el incendio ya ocurrió, luego se compara con lo que pasó de verdad.",
      use: "Aprender cómo funcionan los pronósticos y dónde fallan. Es para estudiar, nunca para decidir si debe evacuar.",
    },
    drones: {
      title: "Drones sobre los focos",
      body: "Seis drones simulados se reparten los focos más fuertes tras cada paso de satélite. La lista muestra batería, altura y objetivo. Los focos son reales.",
      use: "Practicar las decisiones de un equipo de drones: qué vigilar primero y a quién relevar cuando se agota la batería.",
    },
    camera: {
      title: "Lo que ve el dron",
      body: "Esta imagen se genera con el terreno y los datos reales de la quema. EO es una cámara normal. IR, WH y BH muestran calor, y el calor atraviesa el humo.",
      use: "Ver por qué los equipos vuelan con infrarrojo: encuentra el borde del fuego a través del humo y las brasas dentro de lo quemado.",
    },
    response: {
      title: "La respuesta",
      body: "Aviones, helicópteros, autobombas, topadoras y brigadas en acción: quién vuela, qué se lanzó, cuánta línea se abrió. Las unidades son simuladas; la base aérea, el frente y la luz del día son reales.",
      use: "Hacerse una idea de los tiempos. Las aeronaves paran de noche, recargar lleva tiempo, y el fuego no espera.",
    },
    compare: {
      title: "Antes y después",
      body: "Deslice entre imágenes de satélite de antes y después del incendio. El menú Análisis también tiene severidad, hora de llegada y la comparación de todos los incendios.",
      use: "Ver lo que se perdió y lo que el fuego dejó intacto.",
    },
    fires: {
      title: "Más incendios, también los de hoy",
      body: "Haga clic en el nombre para cambiar. Hay incendios documentados de todo el mundo y algunos de los mayores que arden ahora, rehechos cada tres horas.",
      use: "Seguir un incendio que está en las noticias o ponerlo junto a uno del pasado.",
    },
    share: {
      title: "Llévelo consigo",
      body: "Copie un enlace que abre exactamente esta vista, guarde una imagen, grabe un vídeo timelapse o descargue los datos.",
      use: "Usar un incendio en una clase, un informe o una reunión.",
    },
    end: {
      title: "Listo",
      body: "{keys} explica los métodos, las fuentes y sus límites. Este recorrido sigue en el botón Recorrido.",
      use: "Emberline sirve para aprender y analizar. En una emergencia, siga a las autoridades locales.",
    },
  },
};

/** The parts that depend on how the reader points: mouse and keyboard, or fingers. */
export const BY_HAND: Record<Lang, Record<"mouse" | "touch", Record<string, string>>> = {
  en: {
    mouse: { move: "Drag to move, scroll to zoom, right-drag to tilt.", play: "Drag the handle or press Space to play.", keys: "Press ? any time for the keyboard shortcuts. The ⓘ button" },
    touch: { move: "Drag to move, pinch to zoom, slide two fingers up or down to tilt.", play: "Drag the handle or tap play.", keys: "Methods, in the Analysis menu," },
  },
  pt: {
    mouse: { move: "Arraste para mover, role para aproximar, arraste com o botão direito para inclinar.", play: "Arraste o cursor ou aperte Espaço para reproduzir.", keys: "Aperte ? a qualquer momento para ver os atalhos do teclado. O botão ⓘ" },
    touch: { move: "Arraste para mover, use a pinça para aproximar e deslize dois dedos para inclinar.", play: "Arraste o cursor ou toque em play.", keys: "Métodos, no menu Análise," },
  },
  es: {
    mouse: { move: "Arrastre para mover, use la rueda para acercar y el botón derecho para inclinar.", play: "Arrastre el cursor o pulse Espacio para reproducir.", keys: "Pulse ? en cualquier momento para ver los atajos de teclado. El botón ⓘ" },
    touch: { move: "Arrastre para mover, pellizque para acercar y deslice dos dedos para inclinar.", play: "Arrastre el cursor o toque reproducir.", keys: "Métodos, en el menú Análisis," },
  },
};
