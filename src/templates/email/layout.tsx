import type { ReactNode } from 'react';
import {
  Body,
  Column,
  Container,
  Head,
  Heading,
  Html,
  Link,
  Preview,
  Row,
  Section,
  Text,
} from 'react-email';

import { enhancements, theme } from './theme.js';

export interface LayoutProps {
  locale: string;
  preview: string;
  heading: string;
  manageUrl: string;
  unsubscribe?: { url: string; label: string } | undefined; 
  companyAddress: string;
  children: ReactNode;
}

const footerText = {
  margin: '0 0 8px',
  fontSize: '12px',
  lineHeight: '18px',
  color: theme.textTertiary,
} as const;

// The logo is drawn with text, so it shows even when the mail app blocks images.
function Logo() {
  return (
    <Section style={{ padding: '0 4px 24px' }}>
      <Row align="left" style={{ width: 'auto' }}>
        <Column
          className="gx-logo"
          align="center"
          data-skip-in-text="true"
          style={{
            width: '32px',
            height: '32px',
            backgroundColor: theme.logo,
            borderRadius: '8px',
            color: '#ffffff',
            fontSize: '16px',
            lineHeight: '32px',
          }}
        >
          {'\u26A1\uFE0E'}
        </Column>
        <Column
          className="gx-text-primary"
          style={{
            paddingLeft: '10px',
            fontSize: '18px',
            fontWeight: 700,
            color: theme.textPrimary,
          }}
        >
          GridX
        </Column>
      </Row>
    </Section>
  );
}

export function Layout(props: LayoutProps) {
  return (
    <Html lang={props.locale}>
      <Head>
        <meta name="color-scheme" content="light dark" />
        <meta name="supported-color-schemes" content="light dark" />
        <style>{enhancements}</style>
      </Head>
      <Body
        className="gx-page"
        style={{ margin: 0, backgroundColor: theme.page, fontFamily: theme.font }}
      >
        <Preview>{props.preview}</Preview>
        <Section className="gx-page" style={{ backgroundColor: theme.page }}>
          <Container style={{ maxWidth: '560px', padding: '40px 16px' }}>
            <Logo />
            <Section
              className="gx-card"
              style={{
                backgroundColor: theme.surface,
                border: `1px solid ${theme.border}`,
                borderTop: `4px solid ${theme.accent}`,
                borderRadius: '12px',
              }}
            >
              <Row>
                <Column className="gx-card-body" style={{ padding: '36px 40px' }}>
                  <Heading
                    as="h1"
                    className="gx-text-primary"
                    style={{
                      margin: '0 0 16px',
                      fontSize: '24px',
                      lineHeight: '32px',
                      fontWeight: 700,
                      color: theme.textPrimary,
                    }}
                  >
                    {props.heading}
                  </Heading>
                  {props.children}
                </Column>
              </Row>
            </Section>
            <Section style={{ padding: '28px 16px 0', textAlign: 'center' }}>
              <Text className="gx-text-tertiary" style={footerText}>
                You get this email because email notifications are on for your GridX account.
              </Text>
              <Text style={footerText}>
                <Link
                  href={props.manageUrl}
                  style={{ color: theme.accent, textDecoration: 'underline' }}
                >
                  Manage notifications
                </Link>
                {props.unsubscribe && (
                  <>
                    {' · '}
                    <Link
                      href={props.unsubscribe.url}
                      style={{ color: theme.accent, textDecoration: 'underline' }}
                    >
                      {props.unsubscribe.label}
                    </Link>
                  </>
                )}
              </Text>
              <Text className="gx-text-tertiary" style={{ ...footerText, margin: 0 }}>
                GridX, {props.companyAddress}
              </Text>
            </Section>
          </Container>
        </Section>
      </Body>
    </Html>
  );
}
