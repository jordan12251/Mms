import makeWASocket, { 
    DisconnectReason, 
    useMultiFileAuthState,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore,
    Browsers
} from '@whiskeysockets/baileys';
import pino from 'pino';
import express from 'express';

// Configuration depuis variables d'environnement
const PHONE_NUMBER = process.env.PHONE_NUMBER || '243972719987';
const PORT = process.env.PORT || 8000;

// Serveur Express pour garder Koyeb actif
const app = express();
app.use(express.json());

let sock = null;
let qrCode = null;
let pairingCode = null;

// Route de santé (health check)
app.get('/', (req, res) => {
    res.json({ 
        status: 'online',
        connected: sock !== null,
        phone: PHONE_NUMBER,
        qrCode: qrCode,
        pairingCode: pairingCode,
        timestamp: new Date().toISOString()
    });
});

// Route pour obtenir le code de jumelage
app.get('/pairing-code', (req, res) => {
    res.json({
        code: pairingCode,
        phone: PHONE_NUMBER,
        status: sock ? 'connected' : 'disconnected'
    });
});

async function connectWhatsApp() {
    try {
        // Utiliser l'authentification multi-fichiers
        const { state, saveCreds } = await useMultiFileAuthState('./auth_info_baileys');
        
        // Obtenir la dernière version de Baileys
        const { version, isLatest } = await fetchLatestBaileysVersion();
        console.log(`📦 Version WhatsApp Web: ${version.join('.')}`);
        console.log(`✅ Dernière version: ${isLatest ? 'Oui' : 'Non'}`);
        
        sock = makeWASocket({
            version,
            logger: pino({ level: 'silent' }),
            printQRInTerminal: false,
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' }))
            },
            browser: Browsers.macOS('Chrome'),
            markOnlineOnConnect: true,
            syncFullHistory: false,
            mobile: false,
            getMessage: async (key) => {
                return { conversation: '' };
            }
        });

        let pairingCodeRequested = false;

        // Sauvegarder les credentials
        sock.ev.on('creds.update', saveCreds);

        // Gérer la connexion
        sock.ev.on('connection.update', async (update) => {
            const { connection, lastDisconnect, qr } = update;
            
            // QR Code (si disponible)
            if (qr) {
                qrCode = qr;
                console.log('\n📱 QR Code disponible (voir /qr)');
            }
            
            // Demander le pairing code automatiquement
            if ((connection === 'connecting' || qr !== undefined) && 
                !sock.authState.creds.registered && 
                !pairingCodeRequested) {
                
                pairingCodeRequested = true;
                
                console.log('\n╔═══════════════════════════════════════╗');
                console.log('║     📱 GÉNÉRATION PAIRING CODE        ║');
                console.log('╚═══════════════════════════════════════╝\n');
                console.log(`📱 Numéro: ${PHONE_NUMBER}`);
                console.log('⏳ Génération du code de jumelage...\n');
                
                try {
                    const code = await sock.requestPairingCode(PHONE_NUMBER);
                    pairingCode = code.toUpperCase();
                    
                    console.log('╔═══════════════════════════════════════╗');
                    console.log('║                                       ║');
                    console.log(`║     CODE:  ${pairingCode}               ║`);
                    console.log('║                                       ║');
                    console.log('╚═══════════════════════════════════════╝\n');
                    console.log('📱 ÉTAPES SUR WHATSAPP:');
                    console.log('1. Ouvrir WhatsApp');
                    console.log('2. Menu (⋮) → Appareils connectés');
                    console.log('3. Connecter un appareil');
                    console.log('4. "Connecter avec numéro de téléphone"');
                    console.log(`5. Entrer: ${pairingCode}\n`);
                    console.log('⏰ ATTENTION: Code valide 60 secondes!\n');
                    console.log(`🌐 Ou visite: http://localhost:${PORT}/pairing-code\n`);
                    
                } catch (error) {
                    console.log('\n❌ ERREUR:', error.message);
                    pairingCode = null;
                }
            }
            
            if (connection === 'connecting') {
                console.log('🔄 Connexion en cours...');
            }
            
            if (connection === 'close') {
                const statusCode = lastDisconnect?.error?.output?.statusCode;
                const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
                
                console.log('\n❌ Connexion fermée');
                console.log(`Code: ${statusCode}`);
                
                sock = null;
                
                if (shouldReconnect) {
                    console.log('🔄 Reconnexion dans 5 secondes...\n');
                    setTimeout(() => connectWhatsApp(), 5000);
                } else {
                    console.log('\n⚠️ Déconnecté. Redémarrez pour re-jumeler.\n');
                }
            } else if (connection === 'open') {
                console.log('\n╔═══════════════════════════════════════╗');
                console.log('║   ✅ BOT CONNECTÉ AVEC SUCCÈS! ✅     ║');
                console.log('╚═══════════════════════════════════════╝\n');
                console.log('📩 En attente de messages...');
                console.log('💡 Commandes: !ping, !bonjour, !help, !info, !quit\n');
                
                pairingCode = null;
                qrCode = null;
            }
        });

        // Recevoir les messages
        sock.ev.on('messages.upsert', async ({ messages, type }) => {
            if (type !== 'notify') return;
            
            const msg = messages[0];
            if (!msg.message) return;
            
            // Extraire le texte
            const messageText = msg.message.conversation || 
                               msg.message.extendedTextMessage?.text || '';
            
            const from = msg.key.remoteJid;
            const isGroup = from?.endsWith('@g.us');
            
            console.log(`\n📩 Message ${isGroup ? 'groupe' : 'privé'}`);
            console.log(`   De: ${from}`);
            console.log(`   Message: "${messageText}"`);
            
            // Répondre aux commandes
            if (messageText.toLowerCase() === '!ping') {
                await sock.sendMessage(from, { 
                    text: '🏓 Pong! Bot en ligne!' 
                });
                console.log('✅ Répondu: Pong');
            }
            
            if (messageText.toLowerCase() === '!bonjour') {
                await sock.sendMessage(from, { 
                    text: '👋 Salut! Bot WhatsApp avec Baileys v7!' 
                });
                console.log('✅ Répondu: Bonjour');
            }
            
            if (messageText.toLowerCase() === '!help') {
                const helpText = `🤖 *Commandes disponibles*

📌 !ping - Tester le bot
📌 !bonjour - Salutation
📌 !info - Info du bot
📌 !quit - Quitter le groupe (admin uniquement)
📌 !help - Cette aide

Powered by Baileys v7 🚀`;
                
                await sock.sendMessage(from, { text: helpText });
                console.log('✅ Répondu: Help');
            }
            
            if (messageText.toLowerCase() === '!info') {
                const infoText = `ℹ️ *Informations Bot*

✅ Status: En ligne
📦 Baileys: v7.x (ESM)
🔗 Connexion: Stable
⚡ Prêt à répondre!`;
                
                await sock.sendMessage(from, { text: infoText });
                console.log('✅ Répondu: Info');
            }
            
            // ==================== COMMANDE !QUIT ====================
            if (messageText.toLowerCase() === '!quit' && isGroup) {
                try {
                    const groupMetadata = await sock.groupMetadata(from);
                    const participants = groupMetadata.participants;
                    
                    const rawId = sock.user.id;
                    console.log(`\n🔧 Raw ID du bot: ${rawId}`);
                    
                    const messageSender = msg.key.participant || msg.key.remoteJid;
                    console.log(`   👤 Expéditeur du message: ${messageSender}`);
                    
                    let myParticipant = null;
                    let botNumber = null;
                    
                    // Chercher via l'expéditeur du message
                    if (messageSender && messageSender.includes('@')) {
                        const senderNumber = messageSender.split('@')[0];
                        myParticipant = participants.find(p => p.id.split('@')[0] === senderNumber);
                        if (myParticipant) {
                            botNumber = myParticipant.id;
                            console.log(`   ✅ TROUVÉ via expéditeur ! Bot ID: ${botNumber} | Role: ${myParticipant.admin || 'member'}`);
                        }
                    }
                    
                    if (!myParticipant) {
                        await sock.sendMessage(from, { 
                            text: '❌ Impossible de me trouver dans le groupe!' 
                        });
                        return;
                    }
                    
                    const isAdmin = myParticipant.admin === 'admin';
                    const isSuperAdmin = myParticipant.admin === 'superadmin';
                    
                    const newAdminNumber = '243858704832@s.whatsapp.net';
                    const isInGroup = participants.some(p => p.id === newAdminNumber);
                    
                    if (!isInGroup) {
                        try {
                            await sock.sendMessage(from, { 
                                text: '➕ Ajout du nouvel administrateur...' 
                            });
                            
                            await sock.groupParticipantsUpdate(from, [newAdminNumber], 'add');
                            console.log('✅ Numéro ajouté au groupe');
                            
                            await new Promise(resolve => setTimeout(resolve, 2000));
                        } catch (addError) {
                            console.log('⚠️ Impossible d\'ajouter');
                            await sock.sendMessage(from, { 
                                text: '⚠️ Je ne peux pas ajouter de membres.\n\n💡 Nommez-moi admin puis réessayez.' 
                            });
                            return;
                        }
                    }
                    
                    if (isAdmin || isSuperAdmin) {
                        await sock.sendMessage(from, { 
                            text: '⚙️ Promotion en administrateur...' 
                        });
                        
                        await sock.groupParticipantsUpdate(from, [newAdminNumber], 'promote');
                        console.log('✅ Numéro promu en admin');
                        
                        await sock.sendMessage(from, { 
                            text: '👋 Nouvel admin configuré ! Je quitte le groupe. Au revoir !' 
                        });
                    } else {
                        await sock.sendMessage(from, { 
                            text: '⚠️ Numéro ajouté mais je ne peux pas le promouvoir (pas admin).' 
                        });
                    }
                    
                    setTimeout(async () => {
                        await sock.groupLeave(from);
                        console.log('✅ Groupe quitté');
                    }, 2000);
                    
                } catch (error) {
                    console.error('❌ Erreur !quit:', error);
                    await sock.sendMessage(from, { 
                        text: '❌ Erreur: ' + error.message 
                    });
                }
            }
        });

        return sock;

    } catch (error) {
        console.error('❌ Erreur lors de l\'initialisation:', error);
        sock = null;
        throw error;
    }
}

// Démarrer le serveur Express
app.listen(PORT, () => {
    console.log('\n╔═══════════════════════════════════════╗');
    console.log('║  🚀 BOT WHATSAPP - KOYEB READY 🚀    ║');
    console.log('╚═══════════════════════════════════════╝\n');
    console.log(`🌐 Serveur démarré sur le port ${PORT}`);
    console.log(`📱 Numéro configuré: ${PHONE_NUMBER}`);
    console.log(`🔗 Health check: http://localhost:${PORT}/`);
    console.log(`🔐 Pairing code: http://localhost:${PORT}/pairing-code\n`);
    
    // Initialiser la connexion WhatsApp
    connectWhatsApp().catch(err => {
        console.error('❌ Erreur d\'initialisation:', err);
    });
});

// Gestion propre de l'arrêt
process.on('SIGINT', async () => {
    console.log('\n🛑 Arrêt du serveur...');
    if (sock) {
        await sock.logout();
    }
    process.exit(0);
});

process.on('SIGTERM', async () => {
    console.log('\n🛑 Arrêt du serveur (SIGTERM)...');
    if (sock) {
        await sock.logout();
    }
    process.exit(0);
});
