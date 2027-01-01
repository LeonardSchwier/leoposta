package org.schwier.leoposta

import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.cert.*
import java.security.interfaces.RSAPublicKey
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import org.bouncycastle.asn1.cms.AuthEnvelopedData
import org.bouncycastle.asn1.nist.NISTObjectIdentifiers
import org.bouncycastle.asn1.pkcs.PKCSObjectIdentifiers
import org.bouncycastle.asn1.cms.CMSObjectIdentifiers
import org.bouncycastle.cert.jcajce.JcaCertStore
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter
import org.bouncycastle.cert.jcajce.JcaX509CertificateHolder
import org.bouncycastle.cms.*
import org.bouncycastle.cms.jcajce.*
import org.bouncycastle.jce.provider.BouncyCastleProvider
import org.bouncycastle.operator.OutputAEADEncryptor
import org.bouncycastle.operator.jcajce.*
import java.security.spec.MGF1ParameterSpec
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource

internal class SmimeIdentity internal constructor(
    internal val privateKey: PrivateKey, val certificate: X509Certificate,
    internal val chain: List<X509Certificate>, internal val email: String
)

internal open class SmimeEngine(loadAnchors: () -> Set<TrustAnchor>) {
    private val anchors by lazy(loadAnchors)
    private val provider by lazy { BouncyCastleProvider() }

    fun protectedBody(body: String) = body.contains("S/MIME", true) &&
        (body.contains("BEGIN S/MIME", true) || body.contains("END S/MIME", true))

    private fun validate(cert: X509Certificate, chain: List<X509Certificate>, email: String, usage: Int) {
        require(validRecipient(email) && cert.basicConstraints < 0)
        cert.checkValidity()
        require((cert.publicKey as RSAPublicKey).modulus.bitLength() >= 2048)
        require(cert.keyUsage?.getOrNull(usage) == true)
        require(cert.extendedKeyUsage?.contains("1.3.6.1.5.5.7.3.4") == true)
        require(cert.subjectAlternativeNames.orEmpty().any {
            it.firstOrNull() == 1 && (it.getOrNull(1) as? String)?.equals(email, true) == true
        })
        require(anchors.none { it.trustedCert == cert })
        val target = X509CertSelector().apply { certificate = cert }
        val parameters = PKIXBuilderParameters(anchors, target).apply {
            isRevocationEnabled = false
            addCertStore(CertStore.getInstance("Collection", CollectionCertStoreParameters(chain + cert)))
        }
        CertPathBuilder.getInstance("PKIX").build(parameters)
    }

    fun identity(p12: ByteArray, password: CharArray, email: String): SmimeIdentity {
        require(p12.size in 1..1_048_576 && password.isNotEmpty())
        val archive = KeyStore.getInstance("PKCS12", provider)
        archive.load(p12.inputStream(), password)
        val alias = archive.aliases().toList().single { archive.isKeyEntry(it) }
        val chain = archive.getCertificateChain(alias).map { it as X509Certificate }
        val leaf = chain.first()
        validate(leaf, chain, email, 0)
        val key = archive.getKey(alias, password) as PrivateKey
        val proof = Signature.getInstance("SHA256withRSA", provider)
        proof.initSign(key)
        proof.update(leaf.encoded)
        val signed = proof.sign()
        proof.initVerify(leaf)
        proof.update(leaf.encoded)
        check(proof.verify(signed))
        return SmimeIdentity(key, leaf, chain, email)
    }

    fun recipient(der: ByteArray, email: String): X509Certificate {
        require(der.size in 1..1_048_576)
        val certs = CertificateFactory.getInstance("X.509").generateCertificates(der.inputStream())
            .map { it as X509Certificate }
        val leaf = certs.single { it.basicConstraints < 0 }
        validate(leaf, certs, email, 2)
        return leaf
    }

    fun sign(mime: ByteArray, id: SmimeIdentity): ByteArray {
        validate(id.certificate, id.chain, id.email, 0)
        val generator = CMSSignedDataGenerator()
        val signer = JcaContentSignerBuilder("SHA256withRSA").setProvider(provider).build(id.privateKey)
        val digests = JcaDigestCalculatorProviderBuilder().setProvider(provider).build()
        generator.addSignerInfoGenerator(JcaSignerInfoGeneratorBuilder(digests).build(signer, id.certificate))
        generator.addCertificates(JcaCertStore(id.chain))
        return generator.generate(CMSProcessableByteArray(mime), true).encoded
    }

    fun verify(cms: ByteArray, from: String) = checkSignature(cms, from).content

    fun checkSignature(cms: ByteArray, from: String): CheckedSignature {
        require(cms.size in 1..4_194_304)
        val signed = CMSSignedData(cms)
        require(signed.signedContentTypeOID == CMSObjectIdentifiers.data.id)
        val signer = signed.signerInfos.signers.single()
        require(signer.digestAlgOID in setOf(NISTObjectIdentifiers.id_sha256.id,
            NISTObjectIdentifiers.id_sha384.id, NISTObjectIdentifiers.id_sha512.id))
        val converter = JcaX509CertificateConverter().setProvider(provider)
        val chain = signed.certificates.getMatches(null).map(converter::getCertificate)
        val cert = chain.single { signer.sid.match(JcaX509CertificateHolder(it)) }
        validate(cert, chain, from, 0)
        check(signer.verify(JcaSimpleSignerInfoVerifierBuilder().setProvider(provider).build(cert)))
        return CheckedSignature(signed.signedContent.content as ByteArray, from, cert.issuerX500Principal.name)
    }

    fun encrypt(mime: ByteArray, recipients: Map<String, X509Certificate>): ByteArray {
        require(recipients.isNotEmpty())
        recipients.forEach { (email, cert) -> validate(cert, emptyList(), email, 2) }
        return envelope(mime, recipients.values)
    }

    fun encryptFor(mime: ByteArray, email: String, bundle: ByteArray) =
        envelope(mime, listOf(recipient(bundle, email)))

    private fun envelope(mime: ByteArray, certificates: Collection<X509Certificate>): ByteArray {
        val generator = CMSAuthEnvelopedDataGenerator()
        val spec = OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT)
        for (cert in certificates) {
            val wrapper = JceAsymmetricKeyWrapper(spec, cert.publicKey).setProvider(provider)
            generator.addRecipientInfoGenerator(JceKeyTransRecipientInfoGenerator(cert, wrapper))
        }
        val encryptor = JceCMSContentEncryptorBuilder(CMSAlgorithm.AES256_GCM).setProvider(provider).build()
        return generator.generate(CMSProcessableByteArray(mime), encryptor as OutputAEADEncryptor).encoded
    }

    fun decrypt(cms: ByteArray, id: SmimeIdentity): ByteArray {
        require(cms.size in 1..4_194_304)
        validate(id.certificate, id.chain, id.email, 2)
        val encrypted = CMSAuthEnvelopedData(cms)
        val info = AuthEnvelopedData.getInstance(encrypted.toASN1Structure().content).authEncryptedContentInfo
        require(info.contentType == CMSObjectIdentifiers.data)
        require(info.contentEncryptionAlgorithm.algorithm in setOf(CMSAlgorithm.AES256_GCM, CMSAlgorithm.AES128_GCM))
        val recipient = encrypted.recipientInfos.recipients.single {
            it.rid.match(JcaX509CertificateHolder(id.certificate))
        }
        require(recipient.keyEncryptionAlgOID == PKCSObjectIdentifiers.id_RSAES_OAEP.id)
        val decoder = JceKeyTransAuthEnvelopedRecipient(id.privateKey).setProvider(provider)
        return recipient.getContent(decoder)
    }
}

internal class CheckedText(val text: String, val notice: String)

internal object Smime : SmimeEngine(::systemAnchors) {
    private const val SIGNED = "signed-data"
    private const val ENCRYPTED = "authEnveloped-data"
    private const val PREFIX = "-----BEGIN S/MIME "
    private const val END = "-----END S/MIME-----"
    private val ready = linkedMapOf<String, Pair<String, String>>()

    private fun armor(type: String, cms: ByteArray): String {
        require(cms.size in 1..4_194_304)
        val data = java.util.Base64.getEncoder().encodeToString(cms)
        return "$PREFIX$type-----\n$data\n$END"
    }

    fun entity(contentType: String, cms: ByteArray): String {
        val type = javax.mail.internet.ContentType(contentType)
        require(type.match("application/pkcs7-mime") || type.match("application/x-pkcs7-mime"))
        val subtype = type.getParameter("smime-type")
        return armor(when {
            subtype.equals(SIGNED, true) -> SIGNED
            subtype.equals(ENCRYPTED, true) -> ENCRYPTED
            else -> error("Unsupported S/MIME type")
        }, cms)
    }

    private fun unpack(body: String): Pair<String, ByteArray> {
        val lines = body.trim().replace("\r\n", "\n").lines()
        require(lines.size == 3 && lines.last() == END)
        val type = listOf(SIGNED, ENCRYPTED).single { lines.first() == "$PREFIX$it-----" }
        val bytes = java.util.Base64.getDecoder().decode(lines[1])
        require(bytes.size in 1..4_194_304)
        return type to bytes
    }

    fun encrypted(body: String) = body.startsWith("$PREFIX$ENCRYPTED-----")

    fun prepare(body: String, from: String, recipient: String, sign: SmimeIdentity?, bundle: SmimeKeys?, a: Account): String {
        require(validRecipient(recipient) && from == a.email && !protectedBody(body))
        require(sign != null || bundle != null)
        val entity = javax.mail.internet.MimeBodyPart()
        entity.setText(body, "UTF-8")
        entity.setHeader("Content-Type", "text/plain; charset=UTF-8")
        entity.setHeader("Content-Transfer-Encoding", "base64")
        val bytes = java.io.ByteArrayOutputStream().also { entity.writeTo(it) }.toByteArray()
        val result = if (sign != null) {
            require(sign.email == from)
            armor(SIGNED, this.sign(bytes, sign))
        } else {
            armor(ENCRYPTED, checkNotNull(bundle).encrypt(a, recipient, bytes))
        }
        synchronized(ready) {
            if (ready.size == 16) ready.remove(ready.keys.first())
            ready[result] = from to recipient
        }
        return result
    }

    fun readyFor(body: String, from: String, to: String): Boolean =
        synchronized(ready) { ready[body] == (from to to) }

    fun applyTo(message: javax.mail.internet.MimeMessage, body: String, from: String, recipients: List<String>) {
        require(readyFor(body, from, recipients.single()))
        val (type, cms) = unpack(body)
        val media = "application/pkcs7-mime; smime-type=$type; name=smime.p7m"
        message.dataHandler = javax.activation.DataHandler(javax.mail.util.ByteArrayDataSource(cms, media))
        message.setHeader("Content-Type", media)
        message.setHeader("Content-Transfer-Encoding", "base64")
    }

    fun signedText(body: String, from: String): CheckedText {
        val (type, cms) = unpack(body)
        require(type == SIGNED)
        val checked = checkSignature(cms, from)
        return CheckedText(plain(checked.content), checked.notice)
    }

    fun open(body: String, from: String, id: SmimeIdentity?): String {
        val (type, cms) = unpack(body)
        return plain(if (type == ENCRYPTED) decrypt(cms, checkNotNull(id)) else verify(cms, from))
    }

    private fun plain(raw: ByteArray): String {
        val part = javax.mail.internet.MimeBodyPart(raw.inputStream())
        require(part.isMimeType("text/plain"))
        return part.content as String
    }
}

private fun systemAnchors(): Set<TrustAnchor> {
    val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
    factory.init(null as KeyStore?)
    return factory.trustManagers.filterIsInstance<X509TrustManager>()
        .flatMap { it.acceptedIssuers.toList() }.map { TrustAnchor(it, null) }.toSet()
}
