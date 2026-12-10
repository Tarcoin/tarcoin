// Copyright (c) 2026-present The Tarcoin developers
// Distributed under the MIT software license, see the accompanying
// file COPYING or http://www.opensource.org/licenses/mit-license.php.

#ifndef BITCOIN_QT_PQVAULTDIALOG_H
#define BITCOIN_QT_PQVAULTDIALOG_H

#include <QDialog>
#include <QString>

class QLabel;
class QLineEdit;
class QPushButton;
class QPlainTextEdit;

namespace interfaces {
class Node;
}

/**
 * Native TIP-0003 ML-DSA-87 Quantum-Safe Vault (tar1z...) dialog for Tarcoin-Qt.
 */
class PqVaultDialog : public QDialog
{
    Q_OBJECT

public:
    explicit PqVaultDialog(interfaces::Node& node, QWidget* parent = nullptr);
    void setActiveWalletName(const QString& wallet_name);

private Q_SLOTS:
    void onGenerateVault();
    void onSaveVault();
    void onLoadVault();
    void onCopyAddress();
    void onRefreshBalance();
    void onMoveFromQtWallet();
    void onSendFromPqVault();

private:
    interfaces::Node& m_node;
    QString m_wallet_name;
    QString m_pubkey_hex;
    QString m_privkey_hex;

    QLineEdit* m_addr_edit{nullptr};
    QLabel* m_balance_label{nullptr};
    QLineEdit* m_move_amount_edit{nullptr};
    QLineEdit* m_send_to_edit{nullptr};
    QLineEdit* m_send_amount_edit{nullptr};
    QPlainTextEdit* m_status_log{nullptr};

    void logStatus(const QString& msg);
};

#endif // BITCOIN_QT_PQVAULTDIALOG_H
