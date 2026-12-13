let nodemailer = null;
try {
	nodemailer = require("nodemailer");
} catch {
	nodemailer = null;
}

/**
 * Sends an e-mail with the SMTP settings of the module.
 * @param {object} cfg settings.email
 * @param {object} message { subject, text, html, attachments }
 */
async function sendMail (cfg, message) {
	if (!nodemailer) throw new Error("nodemailer is not installed. Run 'npm install' in the module folder.");
	if (!cfg.host) throw new Error("SMTP host is not configured");
	if (!cfg.to) throw new Error("No recipient configured");
	const transport = nodemailer.createTransport({
		host: cfg.host,
		port: Number(cfg.port) || 587,
		secure: Boolean(cfg.secure),
		auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
		connectionTimeout: 15000,
		greetingTimeout: 15000,
		socketTimeout: 30000
	});
	try {
		return await transport.sendMail({
			from: cfg.from || cfg.user,
			to: cfg.to,
			...message
		});
	} finally {
		transport.close();
	}
}

module.exports = { sendMail };
