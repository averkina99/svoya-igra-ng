const TOPICS = ["Тема 1", "Тема 2", "Тема 3", "Тема 4", "Тема 5"];
const VALUES = [100, 200, 300, 400, 500];
const WORDS = ["ёлка", "свеча", "подарок", "звезда", "гирлянда", "мандарин", "сани", "хлопушка"];

function rand(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function pick(list) {
  return list[rand(0, list.length - 1)];
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function svgCard(title, body, accent = "#c9a227") {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="900" height="640" viewBox="0 0 900 640">
  <rect width="900" height="640" fill="#163528"/>
  <rect x="28" y="28" width="844" height="584" rx="28" fill="#f4ead7"/>
  <text x="450" y="110" text-anchor="middle" font-family="Georgia, serif" font-size="28" fill="#7a6230">${escapeXml(title)}</text>
  ${body}
  <circle cx="90" cy="90" r="10" fill="${accent}"/>
  <circle cx="810" cy="90" r="10" fill="${accent}"/>
  <circle cx="90" cy="550" r="10" fill="${accent}"/>
  <circle cx="810" cy="550" r="10" fill="${accent}"/>
</svg>`;
}

function numberHandout(number) {
  const body = `
    <text x="450" y="360" text-anchor="middle" font-family="Georgia, serif" font-size="180" fill="#1d3b2c">${number}</text>
    <text x="450" y="470" text-anchor="middle" font-family="Georgia, serif" font-size="28" fill="#6b5a3a">временная раздатка</text>`;
  return {
    type: "image",
    alt: "Картинка с числом",
    svg: svgCard("Раздатка", body),
  };
}

function shapesHandout(count) {
  const circles = Array.from({ length: count }, (_, index) => {
    const x = 140 + (index % 5) * 150;
    const y = 250 + Math.floor(index / 5) * 140;
    return `<circle cx="${x}" cy="${y}" r="42" fill="#b4233a"/>`;
  }).join("");
  return {
    type: "image",
    alt: "Картинка с фигурами",
    svg: svgCard("Сколько фигур?", circles),
  };
}

function textHandout(text) {
  return { type: "text", text };
}

function makeQuestion(topic, value) {
  const roll = Math.random();

  if (roll < 0.28) {
    const a = rand(6, 19);
    const b = rand(3, 12);
    return {
      topic,
      value,
      prompt: `Временный вопрос на ${value}: сколько будет ${a} × ${b}?`,
      answer: String(a * b),
      handout: null,
    };
  }

  if (roll < 0.5) {
    const number = rand(12, 88);
    return {
      topic,
      value,
      prompt: `Временный вопрос на ${value}: какое число на раздатке?`,
      answer: String(number),
      handout: numberHandout(number),
    };
  }

  if (roll < 0.72) {
    const count = rand(3, 8);
    return {
      topic,
      value,
      prompt: `Временный вопрос на ${value}: сколько красных кругов на картинке?`,
      answer: String(count),
      handout: shapesHandout(count),
    };
  }

  const word = pick(WORDS);
  const masked = `${word[0]}${"·".repeat(Math.max(word.length - 2, 1))}${word[word.length - 1]}`;
  return {
    topic,
    value,
    prompt: `Временный вопрос на ${value}: какое слово загадано на раздатке?`,
    answer: word,
    handout: textHandout(masked),
  };
}

function markSpecials(cells) {
  const spots = [];
  for (let topic = 0; topic < cells.length; topic += 1) {
    for (let value = 0; value < cells[topic].length; value += 1) spots.push([topic, value]);
  }
  for (let i = spots.length - 1; i > 0; i -= 1) {
    const j = rand(0, i);
    [spots[i], spots[j]] = [spots[j], spots[i]];
  }
  const [catA, catB, auctionA, auctionB] = spots;
  cells[catA[0]][catA[1]].kind = "cat";
  cells[catB[0]][catB[1]].kind = "cat";
  cells[auctionA[0]][auctionA[1]].kind = "auction";
  cells[auctionB[0]][auctionB[1]].kind = "auction";
}

export function createRandomPack() {
  const cells = TOPICS.map((topic) => VALUES.map((value) => ({ ...makeQuestion(topic, value), kind: "normal" })));
  markSpecials(cells);
  const finalNumber = rand(20, 70);
  return {
    topics: TOPICS,
    values: VALUES,
    cells,
    final: {
      prompt: "Временный финал: какое число на раздатке?",
      answer: String(finalNumber),
      handout: numberHandout(finalNumber),
    },
  };
}
