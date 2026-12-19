import "dotenv/config";
import express from "express";
import http from "node:http";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { Server } from "socket.io";
import { PrismaClient, Faction } from "@prisma/client";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";

const db = new PrismaClient();
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: process.env.CLIENT_ORIGIN || true } });
const secret = process.env.JWT_SECRET;
if (!secret) throw new Error("JWT_SECRET is required");
app.use(helmet());
app.use(cors({ origin: process.env.CLIENT_ORIGIN || true }));
app.use(express.json({ limit: "20kb" }));
app.use(express.static("client"));
app.get("/", (_req,res) => res.sendFile("index.html", { root: "client" }));
app.use("/api", rateLimit({ windowMs: 60_000, limit: 120 }));

type AuthedRequest = express.Request & { characterId?: string };
const auth = async (req: AuthedRequest, res: express.Response, next: express.NextFunction) => {
  try {
    const token = (req.headers.authorization || "").replace(/^Bearer /, "");
    const payload = jwt.verify(token, secret) as { characterId: string };
    req.characterId = payload.characterId; next();
  } catch { res.status(401).json({ error: "Требуется авторизация" }); }
};
const registerSchema = z.object({
  email: z.string().email().max(180), password: z.string().min(10).max(100),
  nickname: z.string().min(3).max(18).regex(/^[А-Яа-яЁёA-Za-z0-9_-]+$/),
  faction: z.nativeEnum(Faction)
});
const tokenFor = (characterId: string) => jwt.sign({ characterId }, secret, { expiresIn: "7d" });

app.get("/api/health", (_req,res) => res.json({ ok:true, game:"Карантин: Новая Москва" }));
app.post("/api/auth/register", async (req,res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({error:"Проверьте поля регистрации",details:parsed.error.flatten()});
  const {email,password,nickname,faction} = parsed.data;
  try {
    const hash = await bcrypt.hash(password, 12);
    const user = await db.user.create({data:{email,passwordHash:hash,character:{create:{nickname,faction}}},include:{character:true}});
    return res.status(201).json({token:tokenFor(user.character!.id),character:user.character});
  } catch { return res.status(409).json({error:"Email или имя персонажа уже заняты"}); }
});
app.post("/api/auth/login", async (req,res) => {
  const parsed = z.object({email:z.string().email(),password:z.string()}).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({error:"Неверные данные"});
  const user = await db.user.findUnique({where:{email:parsed.data.email},include:{character:true}});
  if (!user || !(await bcrypt.compare(parsed.data.password,user.passwordHash)) || !user.character)
    return res.status(401).json({error:"Неверный email или пароль"});
  res.json({token:tokenFor(user.character.id),character:user.character});
});
app.get("/api/me",auth,async (req:AuthedRequest,res) => {
  const character = await db.character.findUnique({where:{id:req.characterId},include:{inventory:{include:{item:true}}}});
  if (!character) return res.status(404).json({error:"Персонаж не найден"});
  res.json(character);
});
app.get("/api/world",auth,async (_req,res) => res.json(await db.gameLocation.findMany({orderBy:{danger:"asc"}})));
app.post("/api/move",auth,async (req:AuthedRequest,res) => {
  const parsed = z.object({locationId:z.string()}).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({error:"Некорректная локация"});
  const [location,character] = await Promise.all([
    db.gameLocation.findUnique({where:{id:parsed.data.locationId}}),
    db.character.findUnique({where:{id:req.characterId}})
  ]);
  if (!location || !character) return res.status(404).json({error:"Локация или персонаж не найдены"});
  if (character.energy < 5) return res.status(400).json({error:"Недостаточно энергии"});
  const updated = await db.character.update({where:{id:character.id},data:{locationId:location.id,energy:{decrement:5}}});
  io.emit("world:activity",{nickname:character.nickname,action:"прибыл(а)",location:location.name});
  res.json({character:updated,location});
});
app.post("/api/search",auth,async (req:AuthedRequest,res) => {
  const character = await db.character.findUnique({where:{id:req.characterId}});
  if (!character) return res.status(404).json({error:"Персонаж не найден"});
  if (character.energy < 10) return res.status(400).json({error:"Нужно 10 энергии"});
  const location = await db.gameLocation.findUnique({where:{id:character.locationId}});
  if (!location || location.id === "shelter") return res.status(400).json({error:"В убежище искать нечего"});
  const loot = Math.random() < .55 ? "scrap" : (Math.random() < .5 ? "medkit" : "antiseptic");
  const item = await db.item.findUniqueOrThrow({where:{slug:loot}});
  const ambush = Math.random() < location.danger * .07;
  await db.$transaction([
    db.character.update({where:{id:character.id},data:{energy:{decrement:10},xp:{increment:8+location.danger*2},...(ambush?{hp:{decrement:8+location.danger*3}}:{})}}),
    db.inventoryItem.upsert({where:{characterId_itemId:{characterId:character.id,itemId:item.id}},update:{quantity:{increment:1}},create:{characterId:character.id,itemId:item.id,quantity:1}})
  ]);
  const updated = await db.character.findUnique({where:{id:character.id},include:{inventory:{include:{item:true}}}});
  res.json({message:ambush?"Засада! Вы отбились, но получили ранения.":"Поиск завершён.",found:item.name,ambush,character:updated});
});
app.post("/api/use-item",auth,async (req:AuthedRequest,res) => {
  const parsed = z.object({inventoryItemId:z.string()}).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({error:"Предмет не выбран"});
  const row = await db.inventoryItem.findFirst({where:{id:parsed.data.inventoryItemId,characterId:req.characterId},include:{item:true}});
  if (!row || row.quantity < 1) return res.status(404).json({error:"Предмет не найден"});
  if (row.item.type !== "MEDICAL") return res.status(400).json({error:"Этот предмет нельзя использовать так"});
  const character = await db.character.findUniqueOrThrow({where:{id:req.characterId}});
  const healing = row.item.slug === "medkit" ? row.item.power : 0;
  await db.$transaction([
    db.inventoryItem.update({where:{id:row.id},data:{quantity:{decrement:1}}}),
    db.character.update({where:{id:character.id},data:{hp:Math.min(character.maxHp,character.hp+healing),infection:row.item.slug==="antiseptic"?Math.max(0,character.infection-10):character.infection}})
  ]);
  res.json(await db.character.findUnique({where:{id:character.id},include:{inventory:{include:{item:true}}}}));
});
app.get("/api/chat",auth,async (_req,res) => res.json(await db.chatMessage.findMany({where:{channel:"world"},take:40,orderBy:{createdAt:"desc"},include:{character:{select:{nickname:true,faction:true}}}})));
io.use(async (socket,next) => {
  try {
    const token = String(socket.handshake.auth.token || "");
    const payload = jwt.verify(token,secret) as {characterId:string};
    const c = await db.character.findUnique({where:{id:payload.characterId}});
    if (!c) return next(new Error("Персонаж не найден"));
    socket.data.characterId = c.id; socket.data.nickname = c.nickname; next();
  } catch { next(new Error("Не авторизован")); }
});
io.on("connection",socket => {
  socket.join("world");
  socket.on("chat:send",async (body:string) => {
    if (typeof body !== "string" || body.trim().length < 1 || body.length > 300) return;
    const message = await db.chatMessage.create({data:{characterId:socket.data.characterId,body:body.trim(),channel:"world"},include:{character:{select:{nickname:true,faction:true}}}});
    io.to("world").emit("chat:message",message);
  });
});
const port = Number(process.env.PORT || 3000);
server.listen(port,()=>console.log(`New Moscow server listening on :${port}`));
