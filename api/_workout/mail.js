const { sendEmail, transport, parseFrom } = require('../_lib/email');
// Same verified sender address as the Flashcards sign-in codes, under this app's name.
const address = parseFrom(process.env.WORKOUT_FROM || process.env.ANKI_FROM || 'flashcards@samfinegold.me').addr;
module.exports = {
  enabled: Boolean(transport()),
  send: (email, code) => sendEmail({
    to: email,
    from: `Workout Timer <${address}>`,
    subject: `${code} is your Workout Timer code`,
    text: `Your sign-in code is ${code}. It works for 10 minutes.\n\nIf you did not ask for it, ignore this email.`,
    html: `<p style="font:16px Helvetica,Arial,sans-serif">Your Workout Timer sign-in code is</p><p style="font:700 32px Helvetica,Arial,sans-serif;letter-spacing:.2em">${code}</p><p style="font:14px Helvetica,Arial,sans-serif;color:#666">It works for 10 minutes. If you did not ask for it, ignore this email.</p>`
  })
};
