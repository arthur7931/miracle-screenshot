const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const { pages } = require("./pages.json");

// Configuração do monitoramentofunction 
getTomorrowAtFive() {
  const now = new Date();

  const tomorrow = new Date(
    now.toLocaleString("en-US", { timeZone: "America/Sao_Paulo" })
  );

  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(5, 0, 0, 0);

  const formatted = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(tomorrow);

  return new Date(`${formatted}T05:00:00-03:00`);
}

const START = getTomorrowAtFive();
const COUNT = 11;
const INTERVAL = 60_000;

const OUTPUT = path.resolve("screenshots");
const REPORT = path.join(OUTPUT, "report.json");

const VIEWPORT = {
  width: 1920,
  height: 1080
};

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Aguarda um horário absoluto, sem acumular atrasos.
async function waitUntil(target) {
  while (Date.now() < target) {
    await sleep(Math.min(100, target - Date.now()));
  }
}

function safeName(name) {
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
    throw new Error(`Nome de pasta inválido: ${name}`);
  }
  return name;
}

function timestamp(date) {
  return date.toISOString().replace(/:/g, "-");
}

async function capture(session, index, scheduledAt) {
  const startedAt = new Date();
  const filename = path.join(
    session.folder,
    `capture-${String(index + 1).padStart(2, "0")}-${timestamp(scheduledAt)}.png`
  );

  const record = {
    page: session.name,
    scheduledAt: scheduledAt.toISOString(),
    startedAt: startedAt.toISOString(),
    latenessMs: startedAt.getTime() - scheduledAt.getTime(),
    filename,
    status: "pending"
  };

  try {
    if (session.loadError) {
      throw new Error(`Falha no carregamento: ${session.loadError}`);
    }

    await session.page.screenshot({
      path: filename,
      fullPage: false,
      animations: "disabled",
      timeout: 60000
    });

    record.status = "success";
  } catch (error) {
    record.status = "error";
    record.error = error.message;
    console.error(`[ERRO] ${session.name}: ${error.message}`);
  } finally {
    record.finishedAt = new Date().toISOString();
    record.durationMs =
      new Date(record.finishedAt).getTime() - startedAt.getTime();
  }

  console.log(
    `[${record.status.toUpperCase()}] ${session.name} | ` +
    `programado: ${record.scheduledAt} | ` +
    `início: ${record.startedAt} | ` +
    `atraso: ${record.latenessMs}ms`
  );

  return record;
}

async function main() {
  if (!Array.isArray(pages) || pages.length === 0) {
    throw new Error("Nenhuma página cadastrada em pages.json");
  }

  fs.mkdirSync(OUTPUT, { recursive: true });

  const names = new Set();

  for (const item of pages) {
    safeName(item.name);

    if (!item.url || names.has(item.name)) {
      throw new Error(`Página inválida ou nome duplicado: ${item.name}`);
    }

    names.add(item.name);
  }

  const browser = await chromium.launch({
    headless: true
  });

  const sessions = [];
  const report = {
    date: START.toISOString(),
    timezone: "GMT-3",
    expectedPages: pages.length,
    expectedCapturesPerPage: COUNT,
    captures: []
  };

  try {
    console.log("Iniciando preparação das páginas...");

    // Abre todas as páginas em paralelo.
    const preparations = await Promise.all(
      pages.map(async item => {
        const folder = path.join(OUTPUT, safeName(item.name));

        fs.mkdirSync(folder, { recursive: true });

        const page = await browser.newPage({
          viewport: VIEWPORT,
          deviceScaleFactor: 1
        });

        const session = {
          page,
          name: item.name,
          folder,
          loadError: null
        };

        sessions.push(session);

        try {
          console.log(`Carregando: ${item.name}`);

          await page.goto(item.url, {
            waitUntil: "domcontentloaded",
            timeout: 60000
          });

          console.log(`Pronta: ${item.name}`);
        } catch (error) {
          session.loadError = error.message;
          console.error(
            `Falha ao carregar ${item.name}: ${error.message}`
          );
        }

        return session;
      })
    );

    if (preparations.length !== pages.length) {
      throw new Error("Nem todas as páginas foram preparadas.");
    }

    console.log("Todas as páginas foram preparadas.");
    console.log(`Horário inicial: ${START.toISOString()}`);

    // Capturas nos horários absolutos programados.
    for (let i = 0; i < COUNT; i++) {
      const scheduledAt = new Date(
        START.getTime() + i * INTERVAL
      );

      await waitUntil(scheduledAt.getTime());

      console.log(
        `\nRODADA ${i + 1}/${COUNT} | ${scheduledAt.toISOString()}`
      );

      // Inicia todas as capturas em paralelo.
      const results = await Promise.all(
        sessions.map(session =>
          capture(session, i, scheduledAt)
        )
      );

      report.captures.push(...results);

      // Salva o relatório mesmo se houver falhas.
      fs.writeFileSync(
        REPORT,
        JSON.stringify(report, null, 2)
      );
    }

    report.finishedAt = new Date().toISOString();

    report.summary = {
      total: report.captures.length,
      successful: report.captures.filter(
        item => item.status === "success"
      ).length,
      failed: report.captures.filter(
        item => item.status === "error"
      ).length
    };

    console.log("\nMONITORAMENTO FINALIZADO");
    console.log(report.summary);

  } finally {
    fs.writeFileSync(
      REPORT,
      JSON.stringify(report, null, 2)
    );

    await browser.close();
  }
}

main().catch(error => {
  console.error("ERRO FATAL:", error);
  process.exit(1);
});
