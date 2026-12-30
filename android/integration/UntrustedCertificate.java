import java.security.cert.CertPathBuilderException;
import java.util.UUID;
import javax.net.ssl.SSLHandshakeException;
import org.schwier.leoposta.Account;
import org.schwier.leoposta.Mail;

public class UntrustedCertificate {
    interface Operation {
        void run() throws Exception;
    }

    static void expectUnknownIssuer(String protocol, Operation operation) throws Exception {
        try {
            operation.run();
        } catch (Exception failure) {
            boolean handshake = false;
            boolean unknownIssuer = false;
            for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
                handshake |= cause instanceof SSLHandshakeException;
                unknownIssuer |= cause instanceof CertPathBuilderException;
            }
            if (!handshake || !unknownIssuer) throw failure;
            System.out.println("PASS: " + protocol + " rejected the untrusted test certificate");
            return;
        }
        throw new AssertionError(protocol + " accepted the untrusted test certificate");
    }

    public static void main(String[] args) throws Exception {
        var sender = new Account(UUID.randomUUID() + "@example.test", "pass", "localhost", "localhost", 19893, 19465);
        expectUnknownIssuer("IMAP", () -> Mail.INSTANCE.connect(sender, false).close());
        expectUnknownIssuer("SMTP", () -> Mail.INSTANCE.send(sender, "receiver@example.test", "Fixture", "TLS test"));
    }
}
