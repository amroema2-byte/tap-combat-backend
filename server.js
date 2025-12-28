import express from "express";
import dotenv from "dotenv";
import { Telegraf } from "telegraf";
import admin from "firebase-admin";
import fs from "fs";
import crypto from "crypto";

dotenv.config();

const serviceAccount = JSON.parse(
  fs.readFileSync("./firebase-key.json", "utf8")
);

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  databaseURL: `https://${serviceAccount.project_id}.firebaseio.com`
});

const db = admin.database();
const app = express();
app.use(express.json());

/* ---------- Telegram InitData Verify ---------- */
function verifyTelegram(initData) {
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  params.delete("hash");

  const data = Array.from(params.entries())
    .sort()
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");

  const secret = crypto
    .createHash("sha256")
    .update(process.env.BOT_TOKEN)
    .digest();

  const checkHash = crypto
    .createHmac("sha256", secret)
    .update(data)
    .digest("hex");

  return checkHash === hash;
}

/* ---------- Auth Middleware ---------- */
app.use(async (req, res, next) => {
  const initData = req.headers.authorization;
  if (!initData || !verifyTelegram(initData)) {
    return res.status(403).send("Unauthorized");
  }

  const params = new URLSearchParams(initData);
  const user = JSON.parse(params.get("user"));

  const ref = db.ref(`users/${user.id}`);
  const snap = await ref.get();

  if (!snap.exists()) {
    await ref.set({
      username: user.username || "Player",
      country: null,
      points: 0,
      power: 1
    });
  }

  req.userId = user.id;
  req.userRef = ref;
  next();
});

/* ---------- API ---------- */
app.get("/me", async (req, res) => {
  const data = (await req.userRef.get()).val();
  res.json(data);
});

app.post("/tap", async (req, res) => {
  await req.userRef.transaction(u => {
    if (!u) return u;
    u.points += u.power;
    return u;
  });
  res.sendStatus(200);
});

app.post("/country", async (req, res) => {
  await req.userRef.update({ country: req.body.country });
  res.sendStatus(200);
});

app.get("/leaderboard", async (req, res) => {
  const snap = await db.ref("users")
    .orderByChild("points")
    .limitToLast(10)
    .get();

  const users = [];
  snap.forEach(c => users.push({ id: c.key, ...c.val() }));

  users.sort((a, b) => b.points - a.points);
  res.json(users);
});

/* ---------- Telegram Bot (Stars) ---------- */
const bot = new Telegraf(process.env.BOT_TOKEN);

bot.on("pre_checkout_query", ctx =>
  ctx.answerPreCheckoutQuery(true)
);

bot.on("successful_payment", async ctx => {
  const stars = JSON.parse(
    ctx.message.successful_payment.invoice_payload
  ).stars;

  const ref = db.ref(`users/${ctx.from.id}`);
  await ref.transaction(u => {
    if (!u) return u;
    u.power += stars;
    return u;
  });
});

bot.launch();

app.listen(3000, () =>
  console.log("Tap Combat backend running")
);
